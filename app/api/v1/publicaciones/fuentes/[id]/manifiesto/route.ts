/**
 * GET /api/v1/publicaciones/fuentes/[id]/manifiesto — qué listas y piezas ofrece el sitio hoy
 * (para armar la grade). Solo gerente o administrador. Solo lectura sobre el sitio.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { FuenteError, leerFuente, pedirManifiesto } from "@/lib/publicaciones/fuente";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_sources" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const fuente = await leerFuente(createAdminClient(), authz.org.orgId, id.data);
    return ok(await pedirManifiesto(fuente), { requestId });
  } catch (err) {
    if (err instanceof FuenteError) {
      const status = err.code === "fuente_no_encontrada" ? 404 : 502;
      return fail(err.code, "No se pudo leer el sitio de contenido.", status, { requestId });
    }
    return respuestaDeError(err, requestId);
  }
}
