/**
 * GET /api/v1/publicaciones/historial?dias=N — todo lo que pasó en Publicaciones (por defecto 7
 * días, máximo 30): lo que hizo cada persona y lo que hizo el sistema. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { listarHistorial } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "api_audit_log" });
  if (!authz.ok) return authz.response;
  const pedido = Number(req.nextUrl.searchParams.get("dias") ?? 7);
  const dias = Number.isInteger(pedido) ? Math.min(30, Math.max(1, pedido)) : 7;
  try {
    return ok(await listarHistorial(createAdminClient(), authz.org.orgId, dias), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
