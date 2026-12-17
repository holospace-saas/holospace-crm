/**
 * Los efectos reales del ciclo de publicaciones: leer el sitio, guardar archivos, enviar por el
 * canal y pedir permiso al motor de ritmo. Implementa `Efectos` de `ejecucion.ts`.
 *
 * El envío usa el MISMO `sendMessageHandler` de campañas, automatizaciones y envíos a mano:
 * la guarda de organización suspendida, la auditoría del envío y el registro del mensaje valen
 * aquí también. El id de cada mensaje sale de la corrida (idempotencia): si el proceso cae
 * después de enviar, la pasada siguiente encuentra la misma fila en vez de mandar de nuevo.
 */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { sendMessageHandler } from "@/app/api/v1/messages/_handler";
import { getRequestPool } from "@/lib/agent-engine/db/request-pool";
import { decidePacing } from "@/lib/agent-engine/pacing/engine";
import { loadChannelKnobs, loadPacingState, recordSend } from "@/lib/agent-engine/pacing/store";
import type { HandlerCtx } from "@/lib/api/handlers/types";
import { beginServiceAtOrigin } from "@/lib/atendimento/origem";
import { canalTemRiscoDeBanimento } from "@/lib/channels/capabilities";
import { asegurarDireccionDelSitio } from "./guarda";
import { logger } from "@/lib/logger";
import { subirMidiaDaConversa } from "@/lib/messaging/media/upload-da-conversa";
import type { SendMessageInput } from "@/lib/schemas";

import type { ConteudoDePublicacao } from "./contenido";
import type { CorridaFila, DestinoActivo, Efectos, SlotDeDestino } from "./ejecucion";
import { claveDeIntento, clasificarMensaje, type FilaDeMensaje, type ResultadoDeIntento } from "./intentos";
import { leerFuente, resolverCelda, type ResolucionDeCelda } from "./fuente";

const LIMITE_PIEZA_BYTES = 50 * 1024 * 1024;
const TIMEOUT_PIEZA_MS = 60_000;
const LIMITE_LEYENDA = 1024;

/** UUID v4-con-forma determinístico a partir de un texto: el mismo texto da siempre el mismo id. */
export function idDeterministico(texto: string): string {
  const h = createHash("sha256").update(texto).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function bajarPieza(url: string, esperados: number): Promise<Buffer> {
  await asegurarDireccionDelSitio(url);
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_PIEZA_MS);
  try {
    const res = await fetch(url, { signal: ac.signal, redirect: "error" });
    if (!res.ok) throw new Error(`pieza_http_${res.status}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > LIMITE_PIEZA_BYTES) throw new Error("pieza_tamano");
    // El sitio dice cuánto pesa lo que generó: si no coincide, la descarga quedó incompleta.
    if (esperados > 0 && bytes.length !== esperados) throw new Error("pieza_incompleta");
    return bytes;
  } finally {
    clearTimeout(timer);
  }
}

const NOMBRE_DE_FORMATO: Record<ConteudoDePublicacao["formato"], string> = { text: "texto", image: "post (imagen)", reel: "reel (video)" };

/**
 * El aviso que acompaña a cada vista previa: qué publicación es, cuándo y dónde sale, en qué
 * formato, y la pregunta con cómo aceptar o cancelar. Va ARRIBA del contenido: en imagen y video
 * el texto es una leyenda con tope, y lo que se corta tiene que ser el contenido, nunca la pregunta.
 */
export function encabezadoDeVistaPrevia(d: DestinoActivo, c: CorridaFila, slot: SlotDeDestino, formato: ConteudoDePublicacao["formato"]): string {
  const hora = new Intl.DateTimeFormat("es-AR", { timeZone: d.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(c.scheduledFor);
  return [
    `PUBLICACIÓN PARA APROBAR: "${slot.campaign_name}"`,
    `Sale hoy a las ${hora} en el grupo "${d.name}", como ${NOMBRE_DE_FORMATO[formato]}.`,
    `Si no querés que salga, respondé NO antes de esa hora. Si nadie responde, sale.${slot.grupo_aprobacion ? " Vale la primera respuesta que llegue." : ""}`,
    "",
    "────────────",
    "Contenido:",
    "",
  ].join("\n");
}

export function crearEfectos(db: SupabaseClient): Efectos {
  const enviar = async (
    ctx: HandlerCtx,
    conversationId: string,
    contenido: ConteudoDePublicacao,
    texto: string,
    rutaDeArchivo: string | null,
    metadata: Record<string, unknown>,
  ) => {
    const archivo = contenido.arquivos[0];
    const entrada: SendMessageInput =
      rutaDeArchivo && archivo
        ? {
            conversation_id: conversationId,
            type: contenido.formato === "image" ? "image" : "video",
            body: texto.slice(0, LIMITE_LEYENDA) || undefined,
            media_storage_path: rutaDeArchivo,
            media_filename: archivo.nome,
            media_mime: archivo.mime,
            media_size_bytes: archivo.bytes,
            metadata,
          }
        : { conversation_id: conversationId, type: "text", body: texto, metadata };
    return sendMessageHandler(db, ctx, entrada);
  };

  /**
   * Cómo terminó de verdad un mensaje. Lo que quedó en la cola general se cierra acá: si lo mandara
   * otro proceso más tarde, saldría fuera de hora o junto con el próximo intento.
   */
  const cerrar = async (organizationId: string, messageId: string): Promise<ResultadoDeIntento | null> => {
    const leer = async () => (await db.from("messages").select("status, external_id, error_code, error_message, metadata").eq("organization_id", organizationId).eq("id", messageId).maybeSingle()).data as (FilaDeMensaje & { metadata: Record<string, unknown> | null }) | null;
    const m = await leer();
    if (!m) return null;
    if (m.status !== "queued") return clasificarMensaje(m);
    const sinConexion = typeof m.metadata?.queued_reason === "string";
    await db.from("messages").update({ status: "failed", error_code: sinConexion ? "publicacion_sin_conexion" : "publicacion_sin_respuesta", error_message: sinConexion ? "WhatsApp estaba desconectado." : "WhatsApp no contestó." }).eq("organization_id", organizationId).eq("id", messageId).eq("status", "queued");
    const final = await leer();
    return final ? clasificarMensaje(final) : null;
  };

  /** La conversación y el contexto para escribirle a quien aprueba. */
  const haciaAprobacion = async (d: DestinoActivo, slot: SlotDeDestino, clave: string): Promise<{ conversationId: string; ctx: HandlerCtx } | null> => {
    const base = { organization_id: d.organizationId, actor: { type: "webhook_source" as const, id: clave }, internalMessageId: idDeterministico(clave), requestId: clave, publicacionAprobada: true as const };
    if (slot.grupo_aprobacion) return slot.grupo_aprobacion.enabled && slot.grupo_aprobacion.conversationId ? { conversationId: slot.grupo_aprobacion.conversationId, ctx: base } : null;
    if (!d.aprobador) return null;
    const boundary = await beginServiceAtOrigin(db, d.organizationId, d.aprobador.contactId, d.channelSessionId);
    return { conversationId: boundary.conversation_id, ctx: { ...base, serviceBoundary: boundary } };
  };
  const conectado = async (d: DestinoActivo) => ((await db.from("channel_sessions").select("status").eq("organization_id", d.organizationId).eq("id", d.channelSessionId).maybeSingle()).data as { status: string } | null)?.status === "WORKING";

  return {
    async resolver(d: DestinoActivo, slot: SlotDeDestino): Promise<ResolucionDeCelda> {
      if (!slot.source_id) throw new Error("fuente_no_encontrada");
      const fuente = await leerFuente(db, d.organizationId, slot.source_id);
      return resolverCelda(slot, fuente);
    },

    async guardarPieza(d, _runId, resolucion, conversacionDeAprobacion) {
      const pieza = resolucion.pieza;
      if (!pieza || !d.group.conversationId) return null;
      const bytes = await bajarPieza(pieza.url, pieza.bytes);
      const alGrupo = await subirMidiaDaConversa(db, {
        organizationId: d.organizationId,
        conversationId: d.group.conversationId,
        bytes,
        mime: pieza.mime,
        filename: pieza.nombre,
      });
      if (!alGrupo.ok) return null;
      let rutaVistaPrevia = "";
      if (conversacionDeAprobacion) {
        const alAprobador = await subirMidiaDaConversa(db, {
          organizationId: d.organizationId,
          conversationId: conversacionDeAprobacion,
          bytes,
          mime: pieza.mime,
          filename: pieza.nombre,
        });
        if (alAprobador.ok) rutaVistaPrevia = alAprobador.midia.storagePath;
      }
      return {
        archivo: { storage_path: alGrupo.midia.storagePath, mime: alGrupo.midia.mime, nome: pieza.nombre, bytes: alGrupo.midia.sizeBytes },
        rutaVistaPrevia,
      };
    },

    async enviarVistaPrevia(d, c, contenido, rutaVistaPrevia, slot, numero, lote) {
      const clave = claveDeIntento(`publicaciones:preview:${c.id}`, numero);
      const texto = encabezadoDeVistaPrevia(d, c, slot, contenido.formato) + contenido.texto;
      // Con grupo de aprobación la vista previa sale directo a ese grupo (no hay ventana de servicio de un contacto que abrir);
      // sin grupo, al chat 1:1 del aprobador, como siempre.
      let conversationId: string;
      let ctx: HandlerCtx;
      if (slot.grupo_aprobacion) {
        if (!slot.grupo_aprobacion.enabled || !slot.grupo_aprobacion.conversationId) throw new Error("grupo_de_aprobacion_no_disponible");
        conversationId = slot.grupo_aprobacion.conversationId;
        ctx = { organization_id: d.organizationId, actor: { type: "webhook_source", id: clave }, internalMessageId: idDeterministico(clave), requestId: clave, publicacionAprobada: true };
      } else {
        if (!d.aprobador) throw new Error("sin_aprobador");
        const boundary = await beginServiceAtOrigin(db, d.organizationId, d.aprobador.contactId, d.channelSessionId);
        conversationId = boundary.conversation_id;
        ctx = { organization_id: d.organizationId, serviceBoundary: boundary, actor: { type: "webhook_source", id: clave }, internalMessageId: idDeterministico(clave), requestId: clave, publicacionAprobada: true };
      }
      const m = await enviar(ctx, conversationId, contenido, texto, rutaVistaPrevia || null, {
        source: "publicaciones_preview",
        publication_run_id: c.id,
        publication_lote: lote,
        idempotency_key: clave,
      });
      if ((await cerrar(d.organizationId, m.id)) !== "salio") throw new Error("vista_previa_rechazada");
      return m.id;
    },

    async avisarDecision(d, slot, c, decision, texto) {
      if (!c.previewMessageId) return;
      // Una clave por vista previa y decisión: el mismo id de mensaje en cada intento, así las
      // corridas hermanas (otros grupos de la campaña) no repiten el aviso.
      const clave = `publicaciones:aviso:${c.previewMessageId}:${decision}`;
      let conversationId: string;
      let ctx: HandlerCtx;
      if (slot.grupo_aprobacion) {
        if (!slot.grupo_aprobacion.enabled || !slot.grupo_aprobacion.conversationId) return;
        conversationId = slot.grupo_aprobacion.conversationId;
        ctx = { organization_id: d.organizationId, actor: { type: "webhook_source", id: clave }, internalMessageId: idDeterministico(clave), requestId: clave, publicacionAprobada: true };
      } else {
        if (!d.aprobador) return;
        const boundary = await beginServiceAtOrigin(db, d.organizationId, d.aprobador.contactId, d.channelSessionId);
        conversationId = boundary.conversation_id;
        ctx = { organization_id: d.organizationId, serviceBoundary: boundary, actor: { type: "webhook_source", id: clave }, internalMessageId: idDeterministico(clave), requestId: clave, publicacionAprobada: true };
      }
      const m = await sendMessageHandler(db, ctx, {
        conversation_id: conversationId,
        type: "text",
        body: texto,
        reply_to_message_id: c.previewMessageId,
        metadata: { source: "publicaciones_aviso", publication_run_id: c.id, decision, idempotency_key: clave },
      });
      if (m.status === "failed") throw new Error("aviso_rechazado");
    },

    async recordar(d, slot, c, texto) {
      if (!c.previewMessageId || !(await conectado(d))) return;
      const clave = `publicaciones:recordatorio:${c.previewMessageId}`;
      const a = await haciaAprobacion(d, slot, clave);
      if (!a) return;
      const m = await sendMessageHandler(db, a.ctx, { conversation_id: a.conversationId, type: "text", body: texto, reply_to_message_id: c.previewMessageId, metadata: { source: "publicaciones_recordatorio", publication_run_id: c.id, idempotency_key: clave } });
      await cerrar(d.organizationId, m.id);
    },

    async avisarFallas(d, slot, lotes, texto, numero) {
      if (!(await conectado(d))) return;
      const clave = claveDeIntento(`publicaciones:fallas:${[...lotes].sort().join(",")}`, numero);
      const a = await haciaAprobacion(d, slot, clave);
      if (!a) return;
      const m = await sendMessageHandler(db, a.ctx, { conversation_id: a.conversationId, type: "text", body: texto, metadata: { source: "publicaciones_fallas", lotes: [...lotes], idempotency_key: clave } });
      const fin = await cerrar(d.organizationId, m.id);
      logger.info("publicaciones.aviso_de_fallas", { lotes: lotes.length, resultado: fin });
    },

    async resumir(d, slot, dia, texto, numero) {
      if (!(await conectado(d))) return false;
      const clave = claveDeIntento(`publicaciones:resumen:${dia.chat}:${dia.fecha}`, numero);
      const a = await haciaAprobacion(d, slot, clave);
      if (!a) return false;
      const m = await sendMessageHandler(db, a.ctx, { conversation_id: a.conversationId, type: "text", body: texto, metadata: { source: "publicaciones_resumen", fecha: dia.fecha, chat: dia.chat, idempotency_key: clave } });
      return (await cerrar(d.organizationId, m.id)) === "salio";
    },

    async enviarAlGrupo(d, c, contenido, numero) {
      if (!d.group.conversationId) throw new Error("grupo_sin_conversacion");
      const clave = claveDeIntento(`publicaciones:envio:${c.id}`, numero);
      const ctx: HandlerCtx = {
        organization_id: d.organizationId,
        actor: { type: "webhook_source", id: clave },
        internalMessageId: idDeterministico(clave),
        requestId: clave,
        publicacionAprobada: true,
      };
      const ruta = contenido.arquivos[0]?.storage_path ?? null;
      const messageId = idDeterministico(clave);
      try {
        await enviar(ctx, d.group.conversationId, contenido, contenido.texto, ruta, {
          source: "publicaciones",
          publication_run_id: c.id,
          intento: numero,
          idempotency_key: clave,
        });
      } catch (e) {
        const fin = await cerrar(d.organizationId, messageId);
        if (fin === null) throw e; // no llegó ni a registrarse: no salió nada
        return { messageId, resultado: fin };
      }
      return { messageId, resultado: (await cerrar(d.organizationId, messageId)) ?? "incierto" };
    },

    async ritmo(d, now) {
      const pool = getRequestPool();
      const { data: canal } = await db
        .from("channel_sessions")
        .select("daily_message_limit, status, provider")
        .eq("organization_id", d.organizationId)
        .eq("id", d.channelSessionId)
        .maybeSingle();
      const linha = canal as { daily_message_limit: number | null; status: string; provider: string | null } | null;
      // Un número fuera del aire no recibe un envío que quedaría trabado en `sending`.
      if (!linha || linha.status !== "WORKING") return false;
      const k = await loadChannelKnobs(pool, d.organizationId, d.channelSessionId);
      const estado = await loadPacingState(pool, d.organizationId, d.channelSessionId, {
        now,
        timezone: k.knobs.timezone,
        numberActivatedAt: k.numberActivatedAt,
      });
      const decision = decidePacing({
        now,
        knobs: k.knobs,
        // El máximo de Publicaciones es SOLO el de cada grupo (pedido de Javi, 16/12/2026): los envíos
        // del día no cuentan contra un tope total del número. La ventana horaria y la pausa entre
        // mensajes siguen valiendo.
        state: { ...estado, sentToday: 0, abordagensToday: 0 },
        crmDailyLimit: linha.daily_message_limit ?? null,
        banRisk: canalTemRiscoDeBanimento(linha.provider),
      });
      // `allow` con espera pendiente es "todavía no": la corrida sigue aprobada y vuelve al próximo tique.
      if (!decision.allow || decision.waitMs > 0) return false;
      await recordSend(pool, d.organizationId, d.channelSessionId, now, { abordagem: false });
      return true;
    },
  };
}
