/**
 * GET /api/v1/publicaciones/hoy — lo que sale hoy, campaña por campaña y horario por horario, con
 * su estado (programada, frenada, espera tu OK, enviada, no salió y por qué) y, para lo que ya se
 * preparó, el contenido de la vista previa. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { fechaLocalComoTexto, fechaLocalDe } from "@/lib/publicaciones/calendario";
import { listarCorridas, planDeHoy } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_runs" });
  if (!authz.ok) return authz.response;
  try {
    const db = createAdminClient();
    const now = new Date();
    const hoy = fechaLocalComoTexto(fechaLocalDe(now, "America/Argentina/Buenos_Aires"));
    const [envios, corridas] = await Promise.all([planDeHoy(db, authz.org.orgId, now), listarCorridas(db, authz.org.orgId, hoy)]);
    // Una vista previa por horario: el contenido de la primera corrida preparada.
    const vistas: Record<string, { texto: string | null; pieza_url: string | null; pieza_mime: string | null }> = {};
    for (const c of corridas) {
      if (!c.campaign_slot_id || c.local_date !== hoy || vistas[c.campaign_slot_id]) continue;
      const texto = (c.content as { texto?: string } | null)?.texto ?? null;
      if (texto || c.pieza_url) vistas[c.campaign_slot_id] = { texto, pieza_url: c.pieza_url, pieza_mime: c.pieza_mime };
    }
    return ok({ fecha: hoy, ahora: now.toISOString(), envios, vistas }, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
