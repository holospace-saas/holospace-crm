/**
 * PATCH /api/v1/publicaciones/destinos/[id] — nombre, tope diario y pausa de un destino.
 * DELETE — saca el grupo de Publicaciones (sigue encendido en Conexiones).
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { destinoCambioSchema } from "@/lib/publicaciones/schemas";
import { actualizarDestino, quitarDestino } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = destinoCambioSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const d = await actualizarDestino(
      createAdminClient(),
      { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId },
      id.data,
      cuerpo.data,
    );
    return ok(d, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_destinations" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    await quitarDestino(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, id.data);
    return ok({ quitado: true }, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
