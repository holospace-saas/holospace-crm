/**
 * EL AVISO DE MARCA: cuando una marca se frena o se reanuda (a mano, o sola por la regla de los
 * lunes), un mensaje al grupo de aprobación de sus campañas dice qué pasó, quién fue y qué
 * significa hoy. Así nadie se entera tarde de que algo dejó de salir.
 *
 * Sale por el MISMO `sendMessageHandler` que las vistas previas, con id de mensaje determinístico
 * por clave: un reintento encuentra el mismo mensaje en vez de mandar dos. El aviso es
 * informativo: si no sale, el cambio de la marca ya quedó hecho igual.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { logger } from "@/lib/logger";

import { idDeterministico } from "./efectos";

export type ResultadoDelAviso = { enviado: true; grupos: string[] } | { enviado: false; motivo: "sin_grupo_de_aprobacion" | "fallo" };

/** Los grupos de aprobación (encendidos y con conversación) de las campañas de una marca. */
async function gruposDeAprobacionDeLaMarca(db: SupabaseClient, organizationId: string, fuenteId: string) {
  const { data: campanas, error } = await db
    .from("publication_campaigns")
    .select("approval_group_id")
    .eq("organization_id", organizationId)
    .eq("source_id", fuenteId)
    .not("approval_group_id", "is", null);
  if (error) throw new Error("campanas_no_leidas");
  const ids = [...new Set((campanas ?? []).map((c: { approval_group_id: string }) => c.approval_group_id))];
  if (ids.length === 0) return [];
  const { data: grupos, error: e2 } = await db
    .from("channel_session_groups")
    .select("id, subject, enabled, conversation_id")
    .eq("organization_id", organizationId)
    .in("id", ids);
  if (e2) throw new Error("grupos_no_leidos");
  return ((grupos ?? []) as Array<{ id: string; subject: string | null; enabled: boolean; conversation_id: string | null }>).filter((g) => g.enabled && g.conversation_id);
}

/** ¿Ya salió el aviso con esta clave? (el id del mensaje sale de la clave). */
export async function avisoYaEnviado(db: SupabaseClient, organizationId: string, clave: string): Promise<boolean> {
  const { data } = await db.from("messages").select("id").eq("organization_id", organizationId).eq("id", idDeterministico(`${clave}:0`)).maybeSingle();
  return !!data;
}

/**
 * Manda `texto` a cada grupo de aprobación de la marca. `clave` identifica el aviso (un cambio
 * concreto); cada grupo recibe un id propio derivado de ella.
 */
export async function enviarAvisoDeMarca(db: SupabaseClient, organizationId: string, fuenteId: string, texto: string, clave: string): Promise<ResultadoDelAviso> {
  try {
    const grupos = await gruposDeAprobacionDeLaMarca(db, organizationId, fuenteId);
    if (grupos.length === 0) return { enviado: false, motivo: "sin_grupo_de_aprobacion" };
    const enviados: string[] = [];
    for (const [i, g] of grupos.entries()) {
      const k = `${clave}:${i}`;
      const ctx: HandlerCtx = { organization_id: organizationId, actor: { type: "webhook_source", id: k }, internalMessageId: idDeterministico(k), requestId: k, publicacionAprobada: true };
      const m = await sendMessageHandler(db, ctx, {
        conversation_id: g.conversation_id!,
        type: "text",
        body: texto,
        metadata: { source: "publicaciones_aviso_marca", publication_source_id: fuenteId, idempotency_key: k },
      });
      if (m.status !== "failed") enviados.push(g.subject ?? "");
    }
    if (enviados.length === 0) return { enviado: false, motivo: "fallo" };
    logger.info("publicaciones.aviso_de_marca", { organization_id: organizationId, fuente_id: fuenteId, grupos: enviados.length });
    return { enviado: true, grupos: enviados };
  } catch (e) {
    logger.warn("publicaciones.aviso_de_marca_fallido", { organization_id: organizationId, fuente_id: fuenteId, error: e instanceof Error ? e.message : String(e) });
    return { enviado: false, motivo: "fallo" };
  }
}
