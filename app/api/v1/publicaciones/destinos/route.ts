/**
 * GET/POST /api/v1/publicaciones/destinos — los grupos donde se publica, con su grade.
 * Solo gerente o administrador. La organización viene de la sesión, nunca del body.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { destinoNuevoSchema } from "@/lib/publicaciones/schemas";
import { crearDestino, listarDestinos } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  try {
    return ok(await listarDestinos(createAdminClient(), authz.org.orgId), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  const cuerpo = destinoNuevoSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const d = await crearDestino(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, cuerpo.data);
    return ok(d, { requestId, status: 201 });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
