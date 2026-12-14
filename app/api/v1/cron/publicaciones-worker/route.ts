/**
 * GET/POST /api/v1/cron/publicaciones-worker — una pasada del ciclo de publicaciones a grupos
 * (preparar, pedir y leer la aprobación, enviar), minuto a minuto desde el scheduler, más el aviso
 * de la regla de los lunes (`avisarFrenadasDeLunes`) y el resumen del día (`enviarResumenes`).
 *
 * La lógica vive en `lib/publicaciones/ejecucion.ts`; esta ruta solo autentica, llama y audita
 * CUANDO HUBO EFECTO. Una pasada que no hizo nada no es mutación y no ocupa una fila de
 * auditoría (el scheduler la corre 1.440 veces por día).
 *
 * El piso ocioso (`recursoOcioso("publicaciones")`) la saca de la ruta antes de tocar la base
 * cuando ninguna organización encendió la función.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { autorizaCron } from "@/lib/auth/cron-auth";
import { recursoOcioso } from "@/lib/cron/piso-ocioso";
import { logger } from "@/lib/logger";
import { idsDeOrgsParadas } from "@/lib/organizacao/operante";
import { crearEfectos } from "@/lib/publicaciones/efectos";
import { rodarPublicaciones } from "@/lib/publicaciones/ejecucion";
import { crearRepo } from "@/lib/publicaciones/repo-supabase";
import { enviarResumenes } from "@/lib/publicaciones/resumen";
import { avisarFrenadasDeLunes } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * Los pasos de NIVEL SUPERIOR que corren después del portón del piso ocioso. La cerca
 * `tests/unit/cron-passa-pelo-portao.test.ts` compara esta lista con el archivo.
 */
const PASSOS_DEPOIS_DO_PORTAO = ["let resultado", "try", "const huboEfecto", "if (huboEfecto)", "return"] as const;
void PASSOS_DEPOIS_DO_PORTAO;

async function handle(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  if (!autorizaCron(req)) {
    return fail("forbidden", "Cron secret missing or invalid.", 403, { requestId });
  }

  if (await recursoOcioso("publicaciones")) return ok({ pulado: "recurso_ocioso" }, { requestId });

  let resultado;
  try {
    const admin = createAdminClient();
    // Organización suspendida, redactada o archivada no publica: se la saca antes de preparar nada.
    const paradas = new Set(await idsDeOrgsParadas(admin));
    const repo = crearRepo(admin);
    const operantes: typeof repo = {
      ...repo,
      orgsConFuncion: async () => (await repo.orgsConFuncion()).filter((id) => !paradas.has(id)),
    };
    const now = new Date();
    const ciclo = await rodarPublicaciones(operantes, crearEfectos(admin), now);
    // El aviso de la regla de los lunes (una vez por marca y lunes, desde las 07:00). Si falla, el
    // ciclo de envío ya corrió igual y la pasada siguiente lo vuelve a intentar.
    let avisosDeLunes = 0;
    try {
      avisosDeLunes = await avisarFrenadasDeLunes(admin, await operantes.orgsConFuncion(), now);
    } catch (err) {
      logger.warn("[publicaciones-worker] aviso de los lunes falló", { requestId, error: err instanceof Error ? err.message : String(err) });
    }
    // El resumen de las 21:00: qué salió y qué no. Si falla, se vuelve a intentar en la pasada siguiente.
    let resumenes = 0;
    try {
      resumenes = await enviarResumenes(admin, await operantes.orgsConFuncion(), now);
    } catch (err) {
      logger.warn("[publicaciones-worker] resumen del día falló", { requestId, error: err instanceof Error ? err.message : String(err) });
    }
    resultado = { ...ciclo, avisosDeLunes, resumenes };
  } catch (err) {
    logger.error("[publicaciones-worker] pasada falló", { requestId, error: err instanceof Error ? err.message : String(err) });
    return fail("internal_error", "Failed to run publications round.", 500, { requestId });
  }

  const huboEfecto = resultado.creadas + resultado.preparadas + resultado.falladas + resultado.aprobadas + resultado.rechazadas + resultado.vencidas + resultado.enviadas + resultado.falladasAlEnviar + resultado.avisosDeLunes + resultado.resumenes > 0;
  if (huboEfecto) {
    void audit({
      action: "cron.publicaciones_worker",
      organizationId: null,
      bypassedRls: true,
      metadata: resultado as unknown as Record<string, unknown>,
      requestId,
    });
  }

  return ok(resultado, { requestId });
}

export async function GET(req: NextRequest): Promise<Response> {
  return handle(req);
}

export async function POST(req: NextRequest): Promise<Response> {
  return handle(req);
}
