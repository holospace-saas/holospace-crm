/**
 * GET /api/v1/publicaciones/campanas/[id]/vista-previa — lo que publicaría hoy la campaña, traído
 * del sitio en este momento. Solo lectura. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { vistaPreviaDeCampana } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Params): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_campaigns" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    return ok(await vistaPreviaDeCampana(createAdminClient(), authz.org.orgId, id.data), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
