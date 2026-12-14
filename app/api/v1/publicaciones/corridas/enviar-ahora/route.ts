/**
 * POST /api/v1/publicaciones/corridas/enviar-ahora — mandar lo que hoy no salió. Body: { corridas: [id] }.
 * No envía acá: lo deja aprobado y el motor lo manda en la pasada siguiente, un grupo detrás del otro.
 * Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { enviarAhora } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const cuerpoSchema = z.object({ corridas: z.array(z.string().uuid()).min(1).max(50) }).strict();

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_runs" });
  if (!authz.ok) return authz.response;
  const cuerpo = cuerpoSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    return ok(await enviarAhora(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, [...new Set(cuerpo.data.corridas)]), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
