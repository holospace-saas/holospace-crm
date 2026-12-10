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
import { assertUrlDeMidiaSegura } from "@/lib/messaging/media/url-de-midia-externa";
import { subirMidiaDaConversa } from "@/lib/messaging/media/upload-da-conversa";
import type { SendMessageInput } from "@/lib/schemas";

import type { ConteudoDePublicacao } from "./contenido";
import type { CorridaFila, DestinoActivo, Efectos, SlotDeDestino } from "./ejecucion";
import { leerFuente, resolverCelda, type ResolucionDeCelda } from "./fuente";

const LIMITE_PIEZA_BYTES = 50 * 1024 * 1024;
const TIMEOUT_PIEZA_MS = 60_000;
const LIMITE_LEYENDA = 1024;

/** UUID v4-con-forma determinístico a partir de un texto: el mismo texto da siempre el mismo id. */
function idDeterministico(texto: string): string {
  const h = createHash("sha256").update(texto).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

async function bajarPieza(url: string, esperados: number): Promise<Buffer> {
  await assertUrlDeMidiaSegura(url);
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

function encabezadoDeVistaPrevia(d: DestinoActivo, c: CorridaFila): string {
  const hora = new Intl.DateTimeFormat("es-AR", { timeZone: d.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(c.scheduledFor);
  return [
    `VISTA PREVIA para "${d.name}" a las ${hora}.`,
    "Para publicarla, respondé OK citando este mensaje. Para cancelarla, respondé NO. Si no respondés antes de la hora, no se publica.",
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

  return {
    async resolver(d: DestinoActivo, slot: SlotDeDestino): Promise<ResolucionDeCelda> {
      if (!slot.source_id) throw new Error("fuente_no_encontrada");
      const fuente = await leerFuente(db, d.organizationId, slot.source_id);
      return resolverCelda(slot, fuente);
    },

    async guardarPieza(d, _runId, resolucion) {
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
      if (d.aprobador?.conversationId) {
        const alAprobador = await subirMidiaDaConversa(db, {
          organizationId: d.organizationId,
          conversationId: d.aprobador.conversationId,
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

    async enviarVistaPrevia(d, c, contenido, rutaVistaPrevia) {
      if (!d.aprobador) throw new Error("sin_aprobador");
      const boundary = await beginServiceAtOrigin(db, d.organizationId, d.aprobador.contactId, d.channelSessionId);
      const clave = `publicaciones:preview:${c.id}`;
      const ctx: HandlerCtx = {
        organization_id: d.organizationId,
        serviceBoundary: boundary,
        actor: { type: "webhook_source", id: clave },
        internalMessageId: idDeterministico(clave),
        requestId: clave,
      };
      const texto = encabezadoDeVistaPrevia(d, c) + contenido.texto;
      const m = await enviar(ctx, boundary.conversation_id, contenido, texto, rutaVistaPrevia || null, {
        source: "publicaciones_preview",
        publication_run_id: c.id,
        idempotency_key: clave,
      });
      if (m.status === "failed") throw new Error("vista_previa_rechazada");
      return m.id;
    },

    async enviarAlGrupo(d, c, contenido) {
      if (!d.group.conversationId) throw new Error("grupo_sin_conversacion");
      const clave = `publicaciones:envio:${c.id}`;
      const ctx: HandlerCtx = {
        organization_id: d.organizationId,
        actor: { type: "webhook_source", id: clave },
        internalMessageId: idDeterministico(clave),
        requestId: clave,
      };
      const ruta = contenido.arquivos[0]?.storage_path ?? null;
      const m = await enviar(ctx, d.group.conversationId, contenido, contenido.texto, ruta, {
        source: "publicaciones",
        publication_run_id: c.id,
        idempotency_key: clave,
      });
      return { messageId: m.id, fallo: m.status === "failed" };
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
        state: estado,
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
