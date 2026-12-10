/**
 * PUT /api/v1/publicaciones/campanas/[id] — reemplaza la definición completa de una campaña.
 * PATCH — pausa o reanuda ({ paused }). DELETE — la elimina. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { campanaPausaSchema, campanaSchema } from "@/lib/publicaciones/schemas";
import { eliminarCampana, guardarCampana, pausarCampana } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function PUT(req: NextRequest, ctx: Params): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_campaigns" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = campanaSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await guardarCampana(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, id.data, cuerpo.data);
    return ok(r, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function PATCH(req: NextRequest, ctx: Params): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_campaigns" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = campanaPausaSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await pausarCampana(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, id.data, cuerpo.data.paused);
    return ok(r, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function DELETE(_req: NextRequest, ctx: Params): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_campaigns" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    await eliminarCampana(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, id.data);
    return ok({ eliminada: true }, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
