/**
 * PUT /api/v1/publicaciones/funcion — enciende o apaga las publicaciones de la organización.
 * Apagada por defecto. Solo administración.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { funcionSchema } from "@/lib/publicaciones/schemas";
import { definirFuncion } from "@/lib/publicaciones/servicio";

export const dynamic = "force-dynamic";

export async function PUT(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  const cuerpo = funcionSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await definirFuncion({ organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, cuerpo.data.enabled);
    return ok(r, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
