/**
 * POST /api/v1/publicaciones/corridas/[id] — aprobar o rechazar desde la pantalla una
 * publicación que espera aprobación (alternativa a responder por WhatsApp).
 * Body: { decision: "aprobar" | "rechazar" }. Solo gerente o administrador.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { resolverCorrida } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const cuerpoSchema = z.object({ decision: z.enum(["aprobar", "rechazar"]) }).strict();

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_runs" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = cuerpoSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await resolverCorrida(createAdminClient(), { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId }, id.data, cuerpo.data.decision);
    return ok(r, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
