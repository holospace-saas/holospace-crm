/**
 * GET/POST/DELETE /api/v1/publicaciones/destinos/[id]/aprobadores — quién aprueba por WhatsApp
 * las publicaciones de un destino (un contacto de la organización). Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { agregarAprobador, listarAprobadores, quitarAprobador } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const cuerpoSchema = z.object({ contact_id: z.string().uuid() }).strict();

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, ctx: Params): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_approvers" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  if (!id.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    return ok(await listarAprobadores(createAdminClient(), authz.org.orgId, id.data), { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

async function mutar(req: NextRequest, ctx: Params, accion: "agregar" | "quitar", requestId: string, authz: { org: { orgId: string }; user: { id: string } }): Promise<Response> {
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = cuerpoSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  const c = { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId };
  try {
    const db = createAdminClient();
    if (accion === "agregar") return ok(await agregarAprobador(db, c, id.data, cuerpo.data.contact_id), { requestId, status: 201 });
    await quitarAprobador(db, c, id.data, cuerpo.data.contact_id);
    return ok({ quitado: true }, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}

export async function POST(req: NextRequest, ctx: Params): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_approvers" });
  if (!authz.ok) return authz.response;
  return mutar(req, ctx, "agregar", requestId, authz);
}

export async function DELETE(req: NextRequest, ctx: Params): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_approvers" });
  if (!authz.ok) return authz.response;
  return mutar(req, ctx, "quitar", requestId, authz);
}
