/**
 * GET /api/v1/publicaciones/resultados?dia=AAAA-MM-DD — qué salió y qué no ese día (por defecto
 * hoy), por grupo y con cada intento. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";

import { ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { fechaLocalComoTexto, fechaLocalDe } from "@/lib/publicaciones/calendario";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { resultadosDelDia } from "@/lib/publicaciones/resultados";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_runs" });
  if (!authz.ok) return authz.response;
  const now = new Date();
  const pedido = req.nextUrl.searchParams.get("dia") ?? "";
  const valido = /^\d{4}-\d{2}-\d{2}$/.test(pedido) && !Number.isNaN(Date.parse(`${pedido}T00:00:00Z`));
  const dia = valido ? pedido : fechaLocalComoTexto(fechaLocalDe(now, "America/Argentina/Buenos_Aires"));
  try {
    return ok(await resultadosDelDia(createAdminClient(), authz.org.orgId, dia, now), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
