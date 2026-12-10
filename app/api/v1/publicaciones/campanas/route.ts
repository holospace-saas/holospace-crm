/**
 * GET/POST /api/v1/publicaciones/campanas — las campañas de publicación: qué sale, cuándo y en
 * qué grupos. Solo gerente o administrador. La organización viene de la sesión, nunca del body.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { campanaSchema } from "@/lib/publicaciones/schemas";
import { guardarCampana, listarCampanas } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_campaigns" });
  if (!authz.ok) return authz.response;
  try {
    return ok(await listarCampanas(createAdminClient(), authz.org.orgId), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_campaigns" });
  if (!authz.ok) return authz.response;
  const cuerpo = campanaSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await guardarCampana(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, null, cuerpo.data);
    return ok(r, { requestId, status: 201 });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
