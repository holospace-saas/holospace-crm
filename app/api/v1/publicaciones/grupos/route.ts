/**
 * GET /api/v1/publicaciones/grupos — grupos ya encendidos en Conexiones › Grupos que todavía
 * no son destino de publicaciones (con `?para=aprobacion`, todos los encendidos, candidatos a
 * recibir las vistas previas). Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { listarGruposDeAprobacion, listarGruposDisponibles } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  try {
    const db = createAdminClient();
    const datos = new URL(req.url).searchParams.get("para") === "aprobacion" ? await listarGruposDeAprobacion(db, authz.org.orgId) : await listarGruposDisponibles(db, authz.org.orgId);
    return ok(datos, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
