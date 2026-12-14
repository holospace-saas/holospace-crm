/**
 * PATCH /api/v1/publicaciones/fuentes/[id] — pausar o retomar una marca, y su pausa de cada lunes.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { fuentePausaSchema } from "@/lib/publicaciones/schemas";
import { cambiarPausaDeFuente } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_sources" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = fuentePausaSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const f = await cambiarPausaDeFuente(
      createAdminClient(),
      { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId },
      id.data,
      cuerpo.data,
    );
    return ok(f, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
