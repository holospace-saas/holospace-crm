/**
 * GET/POST/DELETE /api/v1/publicaciones/aprobadores — quién aprueba por WhatsApp las
 * publicaciones de la organización (un contacto). Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { aprobadorSchema } from "@/lib/publicaciones/schemas";
import { agregarAprobador, listarAprobadores, quitarAprobador } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_approvers" });
  if (!authz.ok) return authz.response;
  try {
    return ok(await listarAprobadores(createAdminClient(), authz.org.orgId), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_approvers" });
  if (!authz.ok) return authz.response;
  const cuerpo = aprobadorSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await agregarAprobador(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, cuerpo.data.contact_id);
    return ok(r, { requestId, status: 201 });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_approvers" });
  if (!authz.ok) return authz.response;
  const cuerpo = aprobadorSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    await quitarAprobador(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, cuerpo.data.contact_id);
    return ok({ quitado: true }, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
