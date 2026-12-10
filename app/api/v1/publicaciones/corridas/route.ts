/**
 * GET /api/v1/publicaciones/corridas?dias=N — publicaciones de hoy y de los últimos días
 * (por defecto 7, máximo 30). Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { listarCorridas } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_runs" });
  if (!authz.ok) return authz.response;
  const pedido = Number(req.nextUrl.searchParams.get("dias") ?? 7);
  const dias = Number.isInteger(pedido) ? Math.min(30, Math.max(1, pedido)) : 7;
  const desde = new Date(Date.now() - dias * 86_400_000).toISOString().slice(0, 10);
  try {
    return ok(await listarCorridas(createAdminClient(), authz.org.orgId, desde), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
