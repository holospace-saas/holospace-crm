/**
 * GET/POST /api/v1/publicaciones/fuentes — el sitio de donde salen las listas y piezas.
 * La clave se guarda cifrada y nunca vuelve en una respuesta.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { fuenteNuevaSchema } from "@/lib/publicaciones/schemas";
import { crearFuente, listarFuentes } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_sources" });
  if (!authz.ok) return authz.response;
  try {
    return ok(await listarFuentes(createAdminClient(), authz.org.orgId), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  // La clave del sitio da acceso a su contenido: solo administración.
  const authz = await requireRole("admin", { requestId, resource: "publication_sources" });
  if (!authz.ok) return authz.response;
  const cuerpo = fuenteNuevaSchema.safeParse(await req.json().catch(() => null));
  if (!cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const f = await crearFuente(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, cuerpo.data);
    return ok(f, { requestId, status: 201 });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
