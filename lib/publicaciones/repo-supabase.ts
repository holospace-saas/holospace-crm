/**
 * El acceso a datos real del ciclo de publicaciones (cliente de servicio: toda consulta lleva
 * `organization_id` a mano). Implementa `Repo` de `ejecucion.ts`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { clasificarMensaje, type FilaDeMensaje, type Intento } from "./intentos";
import type { CorridaFila, DestinoActivo, EstadoDeCorrida, Repo, SlotDeDestino } from "./ejecucion";

const UNICO = "23505";

type FilaDeCorrida = {
  id: string;
  organization_id: string;
  destination_id: string;
  campaign_slot_id: string | null;
  local_date: string;
  scheduled_for: string;
  state: EstadoDeCorrida;
  content: unknown;
  preview_message_id: string | null;
  state_reason: string | null;
};

const aCorrida = (f: FilaDeCorrida): CorridaFila => ({
  id: f.id,
  organizationId: f.organization_id,
  destinationId: f.destination_id,
  slotId: f.campaign_slot_id,
  localDate: f.local_date,
  scheduledFor: new Date(f.scheduled_for),
  state: f.state,
  content: f.content,
  previewMessageId: f.preview_message_id,
  motivo: f.state_reason,
});

const COLUMNAS_CORRIDA = "id, organization_id, destination_id, campaign_slot_id, local_date, scheduled_for, state, content, preview_message_id, state_reason";

function revisar(error: { message: string } | null, donde: string): void {
  if (error) throw new Error(`publicaciones:${donde}:${error.message}`);
}

export function crearRepo(db: SupabaseClient): Repo {
  return {
    async orgsConFuncion() {
      const { data, error } = await db.from("organizations").select("id").eq("settings->publicaciones->>enabled", "true");
      revisar(error, "orgs");
      return (data ?? []).map((o: { id: string }) => o.id);
    },

    async destinos(organizationId) {
      const { data: filas, error } = await db
        .from("publication_destinations")
        .select("id, organization_id, channel_session_id, group_id, name, daily_cap, timezone, paused, send_until")
        .eq("organization_id", organizationId);
      revisar(error, "destinos");
      const destinos = (filas ?? []) as Array<{
        id: string; organization_id: string; channel_session_id: string; group_id: string;
        name: string; daily_cap: number; timezone: string; paused: boolean; send_until: string | null;
      }>;
      if (destinos.length === 0) return [];
      const ids = destinos.map((d) => d.id);

      const [grupos, targets, campanas, aprobadores] = await Promise.all([
        db.from("channel_session_groups").select("id, group_chat_id, conversation_id, enabled").eq("organization_id", organizationId).in("id", destinos.map((d) => d.group_id)),
        db.from("publication_campaign_targets").select("campaign_id, destination_id, list_ref, position").eq("organization_id", organizationId).in("destination_id", ids),
        db.from("publication_campaigns").select("id, name, source_id, content_type, format, header_text, footer_text, approval_mode, approval_group_id, stagger_minutes, paused").eq("organization_id", organizationId),
        db.from("publication_approvers").select("contact_id, created_at").eq("organization_id", organizationId).order("created_at").limit(1),
      ]);
      revisar(grupos.error, "grupos");
      revisar(targets.error, "targets");
      revisar(campanas.error, "campanas");
      revisar(aprobadores.error, "aprobadores");
      const camps = (campanas.data ?? []) as Array<{
        id: string; source_id: string | null; content_type: SlotDeDestino["content_type"]; format: SlotDeDestino["format"];
        header_text: string | null; footer_text: string | null; approval_mode: SlotDeDestino["approval_mode"]; approval_group_id: string | null; stagger_minutes: number; paused: boolean; name?: string;
      }>;
      const gruposDeAprobacion = [...new Set(camps.map((c) => c.approval_group_id).filter((x): x is string => !!x))];
      const gruposAp = gruposDeAprobacion.length === 0
        ? { data: [] as Array<{ id: string; conversation_id: string | null; enabled: boolean; channel_session_id: string }>, error: null }
        : await db.from("channel_session_groups").select("id, conversation_id, enabled, channel_session_id").eq("organization_id", organizationId).in("id", gruposDeAprobacion);
      revisar(gruposAp.error, "grupos_de_aprobacion");
      const campIds = camps.map((c) => c.id);
      const slots = campIds.length === 0
        ? { data: [] as Array<{ id: string; campaign_id: string; weekday: number; local_time: string; product_index: number | null }>, error: null }
        : await db.from("publication_campaign_slots").select("id, campaign_id, weekday, local_time, product_index").eq("organization_id", organizationId).in("campaign_id", campIds);
      revisar(slots.error, "slots");
      // La pausa de cada marca (fuente): manual, o la de cada lunes hasta que alguien retome.
      const fuenteIds = [...new Set(camps.map((c) => c.source_id).filter((x): x is string => !!x))];
      const fuentes = fuenteIds.length === 0
        ? { data: [] as Array<{ id: string; paused: boolean; weekly_pause: boolean; resumed_at: string | null }>, error: null }
        : await db.from("publication_sources").select("id, paused, weekly_pause, resumed_at").eq("organization_id", organizationId).in("id", fuenteIds);
      revisar(fuentes.error, "fuentes");
      const pausaDe = new Map(
        ((fuentes.data ?? []) as Array<{ id: string; paused: boolean; weekly_pause: boolean; resumed_at: string | null }>).map((f) => [
          f.id,
          { paused: f.paused, weeklyPause: f.weekly_pause, resumedAt: f.resumed_at ? new Date(f.resumed_at) : null },
        ]),
      );

      const aprobadorDeLaOrg = (aprobadores.data ?? [])[0] as { contact_id: string } | undefined;
      const out: DestinoActivo[] = [];
      for (const d of destinos) {
        const g = (grupos.data ?? []).find((x: { id: string }) => x.id === d.group_id) as
          | { group_chat_id: string; conversation_id: string | null; enabled: boolean }
          | undefined;
        if (!g) continue;
        let aprobador: DestinoActivo["aprobador"] = null;
        if (aprobadorDeLaOrg) {
          const { data: conv, error: e } = await db
            .from("conversations")
            .select("id")
            .eq("organization_id", organizationId)
            .eq("contact_id", aprobadorDeLaOrg.contact_id)
            .eq("channel_session_id", d.channel_session_id)
            .eq("is_group", false)
            .order("created_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          revisar(e, "conversacion_del_aprobador");
          let conversationId = (conv as { id: string } | null)?.id ?? null;
          // Quien aprueba puede no haber escrito nunca a este número: su chat se abre acá, para que
          // la vista previa tenga a dónde ir.
          if (!conversationId) {
            const nueva = await db
              .from("conversations")
              .insert({
                organization_id: organizationId,
                contact_id: aprobadorDeLaOrg.contact_id,
                channel_session_id: d.channel_session_id,
                channel: "whatsapp",
                status: "open",
                is_group: false,
                service_started_at: new Date().toISOString(),
              })
              .select("id")
              .single();
            if (nueva.error && (nueva.error as { code?: string }).code !== "23505") revisar(nueva.error, "conversacion_del_aprobador_nueva");
            conversationId = (nueva.data as { id: string } | null)?.id ?? null;
            if (!conversationId) {
              const { data: ya } = await db
                .from("conversations")
                .select("id")
                .eq("organization_id", organizationId)
                .eq("contact_id", aprobadorDeLaOrg.contact_id)
                .eq("channel_session_id", d.channel_session_id)
                .eq("is_group", false)
                .limit(1)
                .maybeSingle();
              conversationId = (ya as { id: string } | null)?.id ?? null;
            }
          }
          aprobador = { contactId: aprobadorDeLaOrg.contact_id, conversationId };
        }
        // La grade del grupo es DERIVADA: un horario por cada horario de cada campaña que lo alcanza.
        const horarios: SlotDeDestino[] = [];
        for (const t of (targets.data ?? []) as Array<{ campaign_id: string; destination_id: string; list_ref: string | null; position: number }>) {
          if (t.destination_id !== d.id) continue;
          const c = camps.find((x) => x.id === t.campaign_id);
          if (!c) continue;
          for (const sl of (slots.data ?? []).filter((x) => x.campaign_id === c.id)) {
            horarios.push({
              id: sl.id,
              weekday: sl.weekday,
              local_time: sl.local_time,
              enabled: !c.paused,
              offset_minutes: t.position * c.stagger_minutes,
              content_type: c.content_type,
              product_index: sl.product_index,
              list_ref: t.list_ref,
              format: c.format,
              approval_mode: c.approval_mode,
              // Solo vale un grupo del MISMO número que el destino: si no, la respuesta no llegaría a este canal.
              grupo_aprobacion: (() => {
                const ga = c.approval_group_id ? (gruposAp.data ?? []).find((x) => x.id === c.approval_group_id) : undefined;
                return ga && ga.channel_session_id === d.channel_session_id ? { conversationId: ga.conversation_id, enabled: ga.enabled } : c.approval_group_id ? { conversationId: null, enabled: false } : null;
              })(),
              campaign_id: c.id,
              campaign_name: c.name ?? "",
              source_id: c.source_id,
              header_text: c.header_text,
              footer_text: c.footer_text,
              marca: c.source_id ? (pausaDe.get(c.source_id) ?? null) : null,
            });
          }
        }
        out.push({
          id: d.id,
          organizationId: d.organization_id,
          channelSessionId: d.channel_session_id,
          name: d.name,
          dailyCap: d.daily_cap,
          timezone: d.timezone,
          paused: d.paused,
          sendUntil: d.send_until ? String(d.send_until).slice(0, 5) : null,
          group: { chatId: g.group_chat_id, conversationId: g.conversation_id, enabled: g.enabled },
          slots: horarios,
          aprobador,
        });
      }
      return out;
    },

    async crearCorrida(c) {
      const { data, error } = await db
        .from("publication_runs")
        .insert({
          organization_id: c.organizationId,
          destination_id: c.destinationId,
          campaign_slot_id: c.slotId,
          local_date: c.localDate,
          scheduled_for: c.scheduledFor.toISOString(),
        })
        .select(COLUMNAS_CORRIDA)
        .single();
      if (error?.code === UNICO) return null;
      revisar(error, "crear_corrida");
      return aCorrida(data as FilaDeCorrida);
    },

    async corridasAbiertas(organizationId) {
      const { data, error } = await db
        .from("publication_runs")
        .select(COLUMNAS_CORRIDA)
        .eq("organization_id", organizationId)
        .in("state", ["preparing", "awaiting_approval", "approved"]);
      revisar(error, "corridas_abiertas");
      return ((data ?? []) as FilaDeCorrida[]).map(aCorrida);
    },

    async intentos(d, c, que, lote) {
      const { data, error } = await db
        .from("messages")
        .select("id, conversation_id, body, status, external_id, error_code, error_message, created_at")
        .eq("organization_id", d.organizationId)
        .eq("metadata->>source", que === "envio" ? "publicaciones" : "publicaciones_preview")
        .eq(que === "envio" ? "metadata->>publication_run_id" : "metadata->>publication_lote", lote)
        .gte("created_at", new Date(c.scheduledFor.getTime() - 24 * 3600_000).toISOString())
        .order("created_at");
      revisar(error, "intentos");
      const filas = (data ?? []) as Array<FilaDeMensaje & { id: string; conversation_id: string; body: string | null; created_at: string }>;
      const out: Intento[] = filas.map((m) => ({ messageId: m.id, cuando: new Date(m.created_at), resultado: clasificarMensaje(m), detalle: m.error_message ?? m.error_code }));
      if (out.length === 0 || out.some((i) => i.resultado === "salio")) return out;
      // WhatsApp pudo mandarlo igual y contestar con error: la copia que devuelve del grupo lo delata.
      const { data: copias, error: e2 } = await db
        .from("messages")
        .select("id, body, created_at")
        .eq("organization_id", d.organizationId)
        .eq("conversation_id", filas[0]!.conversation_id)
        .eq("direction", "outbound")
        .eq("sent_via", "external_device")
        .gte("created_at", new Date(out[0]!.cuando.getTime() - 5_000).toISOString());
      revisar(e2, "copias");
      const textos = new Set(filas.map((f) => (f.body ?? "").trim()).filter((x) => x.length > 0));
      const copia = ((copias ?? []) as Array<{ id: string; body: string | null; created_at: string }>).find((m) => textos.has((m.body ?? "").trim()));
      if (copia) out.push({ messageId: copia.id, cuando: new Date(copia.created_at), resultado: "salio", detalle: null });
      return out;
    },

    async corridasTrabadas(organizationId, antes) {
      const { data, error } = await db.from("publication_runs").select(COLUMNAS_CORRIDA).eq("organization_id", organizationId).eq("state", "sending").lt("updated_at", antes.toISOString());
      revisar(error, "corridas_trabadas");
      return ((data ?? []) as FilaDeCorrida[]).map(aCorrida);
    },

    async corridasConFinal(organizationId, desdeFecha) {
      const { data, error } = await db.from("publication_runs").select("campaign_slot_id, destination_id, local_date, scheduled_for, state, state_reason, updated_at").eq("organization_id", organizationId).gte("local_date", desdeFecha);
      revisar(error, "corridas_con_final");
      return ((data ?? []) as Array<{ campaign_slot_id: string | null; destination_id: string; local_date: string; scheduled_for: string; state: EstadoDeCorrida; state_reason: string | null; updated_at: string }>).map((f) => ({
        slotId: f.campaign_slot_id, destinationId: f.destination_id, localDate: f.local_date, scheduledFor: new Date(f.scheduled_for), state: f.state, motivo: f.state_reason, actualizada: new Date(f.updated_at),
      }));
    },

    async avisosDeFalla(organizationId, desde) {
      const { data, error } = await db.from("messages").select("status, external_id, error_code, error_message, metadata").eq("organization_id", organizationId).eq("metadata->>source", "publicaciones_fallas").gte("created_at", desde.toISOString());
      revisar(error, "avisos_de_falla");
      const out = new Map<string, { avisado: boolean; fallidos: number }>();
      for (const m of (data ?? []) as Array<FilaDeMensaje & { metadata: { lotes?: string[] } | null }>) {
        const fallo = clasificarMensaje(m) === "fallo";
        for (const l of m.metadata?.lotes ?? []) {
          const x = out.get(l) ?? { avisado: false, fallidos: 0 };
          out.set(l, { avisado: x.avisado || !fallo, fallidos: x.fallidos + (fallo ? 1 : 0) });
        }
      }
      return out;
    },

    async vistaPreviaDeHermana({ slotId, localDate, lista, exceptoCorridaId, channelSessionId }) {
      const { data, error } = await db
        .from("publication_runs")
        .select("id, preview_message_id, content, destination_id")
        .eq("campaign_slot_id", slotId)
        .eq("local_date", localDate)
        .neq("id", exceptoCorridaId)
        .not("preview_message_id", "is", null);
      revisar(error, "hermanas");
      const filas = (data ?? []) as Array<{ preview_message_id: string; content: { origem?: { lista?: string | null } } | null; destination_id: string }>;
      if (filas.length === 0) return null;
      // Solo cuenta la que salió por el mismo número (la respuesta se lee en el chat de ese número).
      const { data: ds, error: e2 } = await db.from("publication_destinations").select("id").eq("channel_session_id", channelSessionId).in("id", filas.map((f) => f.destination_id));
      revisar(e2, "hermanas_destinos");
      const mismoNumero = new Set((ds ?? []).map((x: { id: string }) => x.id));
      const igual = filas.find((f) => mismoNumero.has(f.destination_id) && (f.content?.origem?.lista ?? null) === lista);
      return igual?.preview_message_id ?? null;
    },

    async cambiarEstado(id, desde, parche) {
      const fila: Record<string, unknown> = { ...parche };
      for (const k of ["approved_at", "sent_at"] as const) {
        const v = parche[k];
        if (v instanceof Date) fila[k] = v.toISOString();
      }
      const { data, error } = await db.from("publication_runs").update(fila).eq("id", id).in("state", [...desde]).select("id");
      revisar(error, "cambiar_estado");
      return (data ?? []).length > 0;
    },

    async enviadasHoy(destinationId, localDate) {
      const { count, error } = await db
        .from("publication_runs")
        .select("id", { count: "exact", head: true })
        .eq("destination_id", destinationId)
        .eq("local_date", localDate)
        .eq("state", "sent");
      revisar(error, "enviadas_hoy");
      return count ?? 0;
    },

    async manualesHoy(destino, desde) {
      if (!destino.group.conversationId) return 0;
      const { data, error } = await db
        .from("messages")
        .select("body, metadata")
        .eq("organization_id", destino.organizationId)
        .eq("conversation_id", destino.group.conversationId)
        .eq("direction", "outbound")
        .gte("created_at", desde.toISOString());
      revisar(error, "manuales_hoy");
      const filas = (data ?? []) as Array<{ body: string | null; metadata: { source?: string } | null }>;
      const esNuestra = (m: (typeof filas)[number]) => m.metadata?.source === "publicaciones";
      // WhatsApp devuelve una copia de cada publicación: no es un mensaje a mano y no gasta el máximo del día.
      const textos = new Set(filas.filter(esNuestra).map((m) => (m.body ?? "").trim()).filter((x) => x.length > 0));
      return filas.filter((m) => !esNuestra(m) && !textos.has((m.body ?? "").trim())).length;
    },

    async respuestasA(conversationId, previewMessageId, desde) {
      // 1) Las respuestas citadas ("Responder") a esta vista previa: siempre valen.
      const { data, error } = await db
        .from("messages")
        .select("body, created_at")
        .eq("conversation_id", conversationId)
        .eq("reply_to_message_id", previewMessageId)
        .gte("created_at", desde.toISOString())
        .order("created_at");
      revisar(error, "respuestas");
      const citadas = (data ?? []) as Array<{ body: string | null; created_at: string }>;
      // 2) Sin citar: el "OK" suelto que llega a continuación de la vista previa vale solo
      // si esta es la ÚLTIMA vista previa del grupo (no hay otra mandada después); así nunca
      // es ambiguo a cuál publicación responde. Lo aceptado sigue siendo un OK/NO de verdad
      // (`interpretarRespuesta`), no cualquier charla del grupo.
      const { data: vp, error: errVp } = await db
        .from("messages")
        .select("created_at")
        .eq("id", previewMessageId)
        .maybeSingle();
      revisar(errVp, "respuestas_vista_previa");
      const desdeVp = (vp as { created_at: string } | null)?.created_at;
      if (!desdeVp) return citadas.map((m) => m.body);
      const { count: posteriores, error: errPost } = await db
        .from("messages")
        .select("id", { count: "exact", head: true })
        .eq("conversation_id", conversationId)
        .eq("direction", "outbound")
        .gt("created_at", desdeVp)
        // Las vistas previas se graban con `source: "publicaciones_preview"` (efectos.ts); con
        // "publicaciones" (el envío al grupo de destino) esta protección nunca se activaba.
        .eq("metadata->>source", "publicaciones_preview");
      revisar(errPost, "respuestas_vistas_posteriores");
      if ((posteriores ?? 0) > 0) return citadas.map((m) => m.body);
      const { data: sueltas, error: errSueltas } = await db
        .from("messages")
        .select("body, created_at")
        .eq("conversation_id", conversationId)
        // Entrante, O escrito a mano en el teléfono conectado (queda como saliente `external_device`):
        // quien aprueba puede estar usando el mismo número. Se excluye lo que manda el propio sistema.
        .or("sent_via.is.null,sent_via.neq.automation")
        // Solo lo que NO cita nada: lo citado ya entró arriba si cita a esta vista previa, y si
        // cita a otra (un "NO" a la anterior) no es respuesta a esta.
        .is("reply_to_message_id", null)
        .gt("created_at", desdeVp)
        .order("created_at");
      revisar(errSueltas, "respuestas_sueltas");
      const todas = [...citadas, ...((sueltas ?? []) as Array<{ body: string | null; created_at: string }>)];
      todas.sort((a, b) => a.created_at.localeCompare(b.created_at));
      return todas.map((m) => m.body);
    },
  };
}
