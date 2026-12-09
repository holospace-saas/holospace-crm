/**
 * PUT /api/v1/publicaciones/destinos/[id]/grade — reemplaza la grade completa del destino.
 */
import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { respuestaDeError } from "@/lib/publicaciones/http";
import { gradeSchema } from "@/lib/publicaciones/schemas";
import { reemplazarGrade } from "@/lib/publicaciones/servicio";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "publication_slots" });
  if (!authz.ok) return authz.response;
  const id = z.string().uuid().safeParse((await ctx.params).id);
  const cuerpo = gradeSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !cuerpo.success) return fail("validation_error", "Datos inválidos.", 400, { requestId });
  try {
    const r = await reemplazarGrade(
      createAdminClient(),
      { organizationId: authz.org.orgId, actorUserId: authz.user.id, requestId },
      id.data,
      cuerpo.data.slots,
    );
    return ok(r, { requestId });
  } catch (err) {
    return respuestaDeError(err, requestId);
  }
}
