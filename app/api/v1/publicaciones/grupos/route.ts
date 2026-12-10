/**
 * GET /api/v1/publicaciones/grupos — grupos ya encendidos en Conexiones › Grupos que todavía
 * no son destino de publicaciones. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { listarGruposDisponibles } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  try {
    return ok(await listarGruposDisponibles(createAdminClient(), authz.org.orgId), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
