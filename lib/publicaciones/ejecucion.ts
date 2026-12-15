/**
 * EL CICLO DE UNA PUBLICACIÓN: preparar → pedir aprobación → leer la respuesta → enviar.
 *
 * Una pasada (`rodarPublicaciones`) la dispara el cron cada minuto. Todo es idempotente: la
 * corrida nace una sola vez por (slot, fecha local), y cada cambio de estado es un
 * compare-and-set (`cambiarEstado` con los estados de origen permitidos), de modo que dos
 * pasadas simultáneas no publican dos veces.
 *
 * El acceso a datos (`Repo`) y los efectos hacia afuera (`Efectos`: leer el sitio, subir
 * archivos, enviar, pedir permiso de ritmo) se inyectan. Así la secuencia entera se prueba
 * sin base ni red, y la implementación real vive en `repo-supabase.ts` y `efectos.ts`.
 *
 * Principio de seguridad: ante cualquier duda NO se publica. Una corrida que no se aprobó a
 * tiempo, que no pasa las reglas o cuyo contenido no está disponible, no sale.
 */
import { logger } from "@/lib/logger";
import { interpretarRespuesta } from "./aprobacion";
import { corridasDoDia, fechaLocalDe, fechaLocalComoTexto, inicioDoPreparo, instanteDoSlot, minutosDoDia, minutosLocales, type SlotDaGrade } from "./calendario";
import { armarTexto, conteudoDePublicacaoSchema, type ConteudoDePublicacao } from "./contenido";
import { FuenteError, type ResolucionDeCelda } from "./fuente";
import { horaManual, INTENTOS_MAX, siguienteIntento, type Intento, type ResultadoDeIntento } from "./intentos";
import { decidirEnvio, marcaEnPausa, quedoEnLaPausa, type PausaDeMarca } from "./reglas";

// Una sola fuente para el motor y la pantalla (Hoy muestra cuándo llega la vista previa y cuándo vence).
import { MINUTOS_DE_PREPARO, TOLERANCIA_MIN } from "./plan";
export { MINUTOS_DE_PREPARO, TOLERANCIA_MIN };
/** Un solo recordatorio si falta el OK, esta cantidad de minutos antes de la hora. */
export const RECORDATORIO_MIN = 15;
/** Una corrida «enviando» más vieja que esto quedó colgada (reinicio en medio del envío). */
const TRABADA_MIN = 5;
/** Lo que falló hace más que esto ya no se avisa por WhatsApp: queda en Resultados. */
const AVISO_DE_FALLA_MIN = 90;
export const VENTANA_HORARIA = { desde: 7, ate: 22 } as const;

export interface SlotDeDestino extends SlotDaGrade {
  content_type: "price_list_general" | "picks_list" | "product_n";
  product_index: number | null;
  list_ref: string | null;
  format: "text" | "image" | "reel";
  approval_mode: "manual" | "auto";
  /** Grupo donde se pide la aprobación (el primero que responde decide); `null` = el chat del aprobador. */
  grupo_aprobacion: { conversationId: string | null; enabled: boolean } | null;
  /** Campaña de la que sale este horario (fuente de la verdad: la grade del grupo es derivada). */
  campaign_id: string;
  campaign_name: string;
  source_id: string | null;
  header_text: string | null;
  footer_text: string | null;
  /** La pausa de la marca (la fuente) de la campaña; `null` = sin fuente o sin pausa. */
  marca?: PausaDeMarca | null;
}

/** La conversación donde se pide y se lee la aprobación de un horario: el grupo elegido o el chat del aprobador. */
export function conversacionDeAprobacion(d: DestinoActivo, slot: SlotDeDestino): string | null {
  if (slot.grupo_aprobacion) return slot.grupo_aprobacion.enabled ? slot.grupo_aprobacion.conversationId : null;
  return d.aprobador?.conversationId ?? null;
}

export interface DestinoActivo {
  id: string;
  organizationId: string;
  channelSessionId: string;
  name: string;
  dailyCap: number;
  timezone: string;
  paused: boolean;
  /** Hora local (`HH:MM`) después de la cual el grupo no recibe nada; `null` = sin límite. */
  sendUntil?: string | null;
  group: { chatId: string; conversationId: string | null; enabled: boolean };
  slots: SlotDeDestino[];
  /** El aprobador de la organización (fase 1: el primero). Su conversación, en el número de este grupo, es el chat propio de Diego. */
  aprobador: { contactId: string; conversationId: string | null } | null;
}

export type EstadoDeCorrida =
  | "preparing"
  | "awaiting_approval"
  | "approved"
  | "rejected"
  | "expired"
  | "sending"
  | "sent"
  | "failed"
  | "skipped";

export interface CorridaFila {
  id: string;
  organizationId: string;
  destinationId: string;
  slotId: string | null;
  localDate: string;
  scheduledFor: Date;
  state: EstadoDeCorrida;
  content: unknown;
  previewMessageId: string | null;
  motivo?: string | null;
}

export interface CorridaConFinal {
  slotId: string | null;
  destinationId: string;
  localDate: string;
  scheduledFor: Date;
  state: EstadoDeCorrida;
  motivo: string | null;
  actualizada: Date;
}

export interface Repo {
  orgsConFuncion(): Promise<string[]>;
  destinos(organizationId: string): Promise<DestinoActivo[]>;
  /** Crea la corrida si no existe para (horario, grupo, fecha). Devuelve `null` si ya existía. */
  crearCorrida(c: { organizationId: string; destinationId: string; slotId: string; localDate: string; scheduledFor: Date }): Promise<CorridaFila | null>;
  corridasAbiertas(organizationId: string): Promise<CorridaFila[]>;
  /**
   * La vista previa que otro grupo de la MISMA campaña ya mandó hoy para este mismo contenido
   * (misma lista): se reutiliza, así quien aprueba recibe una sola vez cada variante.
   */
  vistaPreviaDeHermana(c: { slotId: string; localDate: string; lista: string | null; exceptoCorridaId: string; channelSessionId: string }): Promise<string | null>;
  /** Compare-and-set: cambia solo si el estado actual está en `desde`. */
  cambiarEstado(id: string, desde: readonly EstadoDeCorrida[], parche: Partial<{ state: EstadoDeCorrida; state_reason: string | null; content: unknown; preview_message_id: string | null; approval_message_id: string | null; approved_at: Date | null; sent_message_id: string | null; sent_at: Date | null }>): Promise<boolean>;
  /** Los intentos anteriores, en orden. Las vistas previas se cuentan por horario (las comparten los grupos); los envíos, por corrida. */
  intentos(d: DestinoActivo, c: CorridaFila, que: "vista_previa" | "envio", lote: string): Promise<Intento[]>;
  /** Corridas que quedaron en «enviando» desde antes de `antes`. */
  corridasTrabadas(organizationId: string, antes: Date): Promise<CorridaFila[]>;
  /** Las corridas desde esa fecha local, con su final, para avisar lo que no salió. */
  corridasConFinal(organizationId: string, desdeFecha: string): Promise<CorridaConFinal[]>;
  /** Por lote (horario y fecha): si ya se avisó y cuántas veces falló el aviso. */
  avisosDeFalla(organizationId: string, desde: Date): Promise<Map<string, { avisado: boolean; fallidos: number }>>;
  enviadasHoy(destinationId: string, localDate: string): Promise<number>;
  /** Mensajes que la propia persona mandó a mano al grupo desde la medianoche local. */
  manualesHoy(destino: DestinoActivo, desde: Date): Promise<number>;
  /** Textos de las respuestas (mensajes de la conversación del aprobador que citan la vista previa). */
  respuestasA(conversationId: string, previewMessageId: string, desde: Date): Promise<Array<string | null>>;
}

export interface Efectos {
  resolver(destino: DestinoActivo, slot: SlotDeDestino): Promise<ResolucionDeCelda>;
  /** Baja la pieza y la sube al Storage de la conversación del grupo (y la del aprobador, para la vista previa). */
  guardarPieza(destino: DestinoActivo, runId: string, resolucion: ResolucionDeCelda, conversacionDeAprobacion: string | null): Promise<{ archivo: ConteudoDePublicacao["arquivos"][number]; rutaVistaPrevia: string } | null>;
  enviarVistaPrevia(destino: DestinoActivo, corrida: CorridaFila, contenido: ConteudoDePublicacao, rutaVistaPrevia: string | null, slot: SlotDeDestino, numero: number, lote: string): Promise<string>;
  enviarAlGrupo(destino: DestinoActivo, corrida: CorridaFila, contenido: ConteudoDePublicacao, numero: number): Promise<{ messageId: string; resultado: ResultadoDeIntento }>;
  /** Pide permiso al motor de ritmo del número; si lo da, queda registrado como envío. */
  ritmo(destino: DestinoActivo, now: Date): Promise<boolean>;
  /**
   * Responde en la conversación de aprobación, citando la vista previa, qué se decidió. Una sola
   * vez por vista previa y decisión (idempotente): las corridas hermanas que se deciden después
   * con la misma respuesta no repiten el aviso.
   */
  avisarDecision(destino: DestinoActivo, slot: SlotDeDestino, corrida: CorridaFila, decision: "aprobar" | "rechazar", texto: string): Promise<void>;
  /** Un solo recordatorio por vista previa. */
  recordar(destino: DestinoActivo, slot: SlotDeDestino, corrida: CorridaFila, texto: string): Promise<void>;
  /** Un solo mensaje con todo lo que no salió. Con el número desconectado no manda nada: se vuelve a ver en la pasada siguiente. */
  avisarFallas(destino: DestinoActivo, slot: SlotDeDestino, lotes: readonly string[], texto: string, numero: number): Promise<void>;
  /** El resumen del día, a quien aprueba. Con el número desconectado no manda nada ni gasta un intento. */
  resumir(destino: DestinoActivo, slot: SlotDeDestino, dia: { fecha: string; chat: string }, texto: string, numero: number): Promise<boolean>;
}

export interface Resultado {
  creadas: number;
  preparadas: number;
  falladas: number;
  aprobadas: number;
  rechazadas: number;
  vencidas: number;
  enviadas: number;
  falladasAlEnviar: number;
  esperando: number;
}

const vacio = (): Resultado => ({ creadas: 0, preparadas: 0, falladas: 0, aprobadas: 0, rechazadas: 0, vencidas: 0, enviadas: 0, falladasAlEnviar: 0, esperando: 0 });

const dentro = (now: Date, c: CorridaFila) => now.getTime() <= c.scheduledFor.getTime() + TOLERANCIA_MIN * 60_000;

function motivoDeFuente(e: unknown): string {
  return e instanceof FuenteError ? e.code : "error_al_preparar";
}

async function crearLasDelDia(repo: Repo, d: DestinoActivo, now: Date, r: Resultado): Promise<void> {
  if (d.paused || !d.group.enabled) return;
  const hoy = fechaLocalDe(now, d.timezone);
  const limite = d.sendUntil ? minutosDoDia(d.sendUntil) : null;
  for (const c of corridasDoDia(d.slots, hoy, d.timezone)) {
    const desde = inicioDoPreparo(c.scheduledFor, MINUTOS_DE_PREPARO).getTime();
    const hasta = c.scheduledFor.getTime() + TOLERANCIA_MIN * 60_000;
    if (now.getTime() < desde || now.getTime() > hasta) continue;
    // Marca esperando listas, u horario que quedó dentro de la pausa: no se prepara nada.
    const marca = d.slots.find((s) => s.id === c.slotId)?.marca ?? null;
    if (marcaEnPausa(marca, now, d.timezone) || quedoEnLaPausa(marca, c.scheduledFor)) continue;
    // Un horario que cae después de la hora límite del grupo nunca podría salir: ni se prepara.
    if (limite !== null && minutosLocales(c.scheduledFor, d.timezone) >= limite) continue;
    const nueva = await repo.crearCorrida({ organizationId: d.organizationId, destinationId: d.id, slotId: c.slotId, localDate: c.localDate, scheduledFor: c.scheduledFor });
    if (nueva) r.creadas++;
  }
}

async function preparar(repo: Repo, fx: Efectos, d: DestinoActivo, c: CorridaFila, now: Date, r: Resultado): Promise<void> {
  const slot = d.slots.find((s) => s.id === c.slotId);
  const fallar = async (motivo: string) => {
    if (await repo.cambiarEstado(c.id, ["preparing"], { state: "failed", state_reason: motivo })) r.falladas++;
  };
  if (!slot) return fallar("slot_eliminado");
  if (!d.group.conversationId) return fallar("grupo_sin_conversacion");
  const convAprobacion = conversacionDeAprobacion(d, slot);
  if (slot.approval_mode === "manual" && !convAprobacion) return fallar(slot.grupo_aprobacion ? "grupo_de_aprobacion_no_disponible" : "sin_aprobador");
  if (!dentro(now, c)) return fallar("fuera_de_tiempo");

  const lote = loteDeVistaPrevia(d, slot, c.localDate);
  let numero = 1;
  if (slot.approval_mode === "manual") {
    const sig = siguienteIntento(await repo.intentos(d, c, "vista_previa", lote), now);
    if (sig.tipo === "cortar") return fallar("vista_previa_no_enviada");
    if (sig.tipo === "esperar") {
      r.esperando++;
      return;
    }
    if (sig.tipo === "enviar") numero = sig.numero;
  }

  let resolucion: ResolucionDeCelda;
  try {
    resolucion = await fx.resolver(d, slot);
  } catch (e) {
    return fallar(motivoDeFuente(e));
  }

  let archivos: ConteudoDePublicacao["arquivos"] = [];
  let rutaVistaPrevia: string | null = null;
  if (resolucion.pieza) {
    try {
      const guardada = await fx.guardarPieza(d, c.id, resolucion, convAprobacion);
      if (!guardada) return fallar("pieza_no_disponible");
      archivos = [guardada.archivo];
      rutaVistaPrevia = guardada.rutaVistaPrevia;
    } catch {
      return fallar("pieza_no_disponible");
    }
  }

  const valido = conteudoDePublicacaoSchema.safeParse({
    version: 1,
    tipo: slot.content_type,
    formato: slot.format,
    texto: armarTexto(slot.format, slot.header_text, resolucion.texto, slot.footer_text),
    arquivos: archivos,
    origem: { lista: resolucion.origen.lista, produto: resolucion.origen.produto },
    preparado_em: now.toISOString(),
  });
  if (!valido.success) return fallar("contenido_invalido");

  if (slot.approval_mode === "auto") {
    if (await repo.cambiarEstado(c.id, ["preparing"], { state: "approved", content: valido.data, approved_at: now })) r.preparadas++;
    return;
  }
  try {
    // Una sola vista previa por variante: si otro grupo de la campaña ya la mandó, esta corrida
    // espera la misma respuesta y no molesta de nuevo a quien aprueba.
    const hermana = await repo.vistaPreviaDeHermana({ slotId: slot.id, localDate: c.localDate, lista: resolucion.origen.lista, exceptoCorridaId: c.id, channelSessionId: d.channelSessionId });
    const previewId = hermana ?? (await fx.enviarVistaPrevia(d, c, valido.data, rutaVistaPrevia, slot, numero, lote));
    if (await repo.cambiarEstado(c.id, ["preparing"], { state: "awaiting_approval", content: valido.data, preview_message_id: previewId })) r.preparadas++;
  } catch {
    // Sigue «preparando»: la pasada siguiente mira los intentos y decide si repite, espera o corta.
    r.esperando++;
  }
}

/** Las vistas previas se cuentan por horario, fecha, lista y número: los grupos de la campaña comparten una. */
const loteDeVistaPrevia = (d: DestinoActivo, slot: SlotDeDestino, localDate: string) => `${slot.id}:${localDate}:${slot.list_ref ?? "-"}:${d.channelSessionId}`;

/**
 * Los grupos que salen con ESTA vista previa: los de la campaña en el mismo horario y, en listas
 * de precios, con la misma lista (cada lista tiene su propia vista previa). Cada uno a su hora,
 * con el escalonamiento de la campaña. Grupo pausado o apagado no cuenta: no va a salir.
 */
export function gruposDeLaVistaPrevia(destinos: readonly DestinoActivo[], slot: SlotDeDestino, c: CorridaFila): Array<{ nombre: string; hora: Date }> {
  const out: Array<{ nombre: string; hora: Date }> = [];
  for (const d of destinos) {
    if (d.paused || !d.group.enabled) continue;
    const s = d.slots.find((x) => x.id === slot.id && x.enabled && (slot.content_type !== "price_list_general" || x.list_ref === slot.list_ref));
    if (!s) continue;
    const hoy = fechaLocalDe(c.scheduledFor, d.timezone);
    const corrida = corridasDoDia([s], hoy, d.timezone)[0];
    if (corrida) out.push({ nombre: d.name, hora: corrida.scheduledFor });
  }
  return out.sort((a, b) => a.hora.getTime() - b.hora.getTime() || a.nombre.localeCompare(b.nombre));
}

/** El aviso que se responde en la conversación de aprobación cuando llega el OK o el NO. */
export function textoDelAviso(decision: "aprobar" | "rechazar", campana: string, grupos: ReadonlyArray<{ nombre: string; hora: Date }>, timezone: string, now?: Date): string {
  const hora = (h: Date) => new Intl.DateTimeFormat("es-AR", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(h);
  if (decision === "rechazar") {
    if (grupos.length === 1) return `❌ Rechazada: «${campana}» no se publica hoy a las ${hora(grupos[0]!.hora)} en el grupo ${grupos[0]!.nombre}.`;
    return `❌ Rechazada: «${campana}» no se publica hoy en ninguno de sus ${grupos.length} grupos.`;
  }
  if (now && grupos.some((g) => g.hora.getTime() <= now.getTime())) return `✅ Aprobada: «${campana}» se publica ahora${grupos.length === 1 ? ` en el grupo ${grupos[0]!.nombre}` : ` en ${grupos.length} grupos, uno después del otro`}.`;
  if (grupos.length === 1) return `✅ Aprobada: «${campana}» se publica hoy a las ${hora(grupos[0]!.hora)} en el grupo ${grupos[0]!.nombre}.`;
  return [`✅ Aprobada: «${campana}» se publica hoy en ${grupos.length} grupos:`, ...grupos.map((g) => `• ${g.nombre}, ${hora(g.hora)}`)].join("\n");
}

async function avisar(fx: Efectos, destinos: readonly DestinoActivo[], d: DestinoActivo, slot: SlotDeDestino, c: CorridaFila, decision: "aprobar" | "rechazar", now: Date): Promise<void> {
  const grupos = gruposDeLaVistaPrevia(destinos, slot, c);
  if (grupos.length === 0) grupos.push({ nombre: d.name, hora: c.scheduledFor });
  try {
    await fx.avisarDecision(d, slot, c, decision, textoDelAviso(decision, slot.campaign_name, grupos, d.timezone, now));
    logger.info("publicaciones.aviso_de_decision", { corrida_id: c.id, decision, grupos: grupos.length });
  } catch (e) {
    // El aviso es informativo: si no sale, la decisión ya quedó tomada y la publicación sigue igual.
    logger.warn("publicaciones.aviso_de_decision_fallido", { corrida_id: c.id, decision, error: e instanceof Error ? e.message : String(e) });
  }
}

async function leerRespuesta(repo: Repo, fx: Efectos, destinos: readonly DestinoActivo[], d: DestinoActivo, c: CorridaFila, now: Date, r: Resultado): Promise<void> {
  if (!dentro(now, c)) {
    if (await repo.cambiarEstado(c.id, ["awaiting_approval"], { state: "expired", state_reason: "sin_aprobacion_a_tiempo" })) r.vencidas++;
    return;
  }
  const slot = d.slots.find((s) => s.id === c.slotId);
  const conv = slot ? conversacionDeAprobacion(d, slot) : null;
  if (!conv || !c.previewMessageId) {
    r.esperando++;
    return;
  }
  const respuestas = await repo.respuestasA(conv, c.previewMessageId, new Date(c.scheduledFor.getTime() - 24 * 3600_000));
  logger.info("publicaciones.revision_de_aprobacion", {
    corrida_id: c.id,
    hora: c.scheduledFor.toISOString(),
    respuestas_candidatas: respuestas.length,
    entendidas: respuestas.map((t) => interpretarRespuesta(t)),
  });
  // La primera respuesta que decide, en orden de llegada, gana; el resto no cambia nada.
  for (const texto of respuestas) {
    const v = interpretarRespuesta(texto);
    if (v === "aprobar") {
      if (await repo.cambiarEstado(c.id, ["awaiting_approval"], { state: "approved", approved_at: now })) {
        r.aprobadas++;
        logger.info("publicaciones.aprobada", { corrida_id: c.id, hora: c.scheduledFor.toISOString() });
        if (slot) await avisar(fx, destinos, d, slot, c, "aprobar", now);
        // Si el OK llegó sobre la hora, sale en esta misma pasada: esperar un minuto podía vencerla.
        await enviar(repo, fx, d, { ...c, state: "approved" }, now, r);
      }
      return;
    }
    if (v === "rechazar") {
      if (await repo.cambiarEstado(c.id, ["awaiting_approval"], { state: "rejected", state_reason: "rechazada_por_el_aprobador" })) {
        r.rechazadas++;
        if (slot) await avisar(fx, destinos, d, slot, c, "rechazar", now);
      }
      return;
    }
  }
  // Si nadie dice NO, sale (pedido de Javi, 14/12/2026; doc de producto 13, regla 7): llegada la hora
  // se aprueba sola, sin `approved_at` (así se distingue del OK), y sale en esta misma pasada.
  if (now.getTime() >= c.scheduledFor.getTime()) {
    if (await repo.cambiarEstado(c.id, ["awaiting_approval"], { state: "approved", approved_at: null })) {
      r.aprobadas++;
      logger.info("publicaciones.aprobada_sin_respuesta", { corrida_id: c.id, hora: c.scheduledFor.toISOString() });
      await enviar(repo, fx, d, { ...c, state: "approved" }, now, r);
    }
    return;
  }
  const falta = c.scheduledFor.getTime() - now.getTime();
  if (slot && falta > 0 && falta <= RECORDATORIO_MIN * 60_000) {
    const hora = (h: number) => new Intl.DateTimeFormat("es-AR", { timeZone: d.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(h));
    try {
      await fx.recordar(d, slot, c, `⏰ «${slot.campaign_name}» sale a las ${hora(c.scheduledFor.getTime())}. Si no querés que salga, respondé NO a la vista previa antes de esa hora.`);
    } catch (e) {
      logger.warn("publicaciones.recordatorio_fallido", { corrida_id: c.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  r.esperando++;
}

async function enviar(repo: Repo, fx: Efectos, d: DestinoActivo, c: CorridaFila, now: Date, r: Resultado): Promise<void> {
  const previos = await repo.intentos(d, c, "envio", c.id);
  const manual = horaManual(c.motivo) !== null;
  let sig = siguienteIntento(previos, now);
  // «Enviar ahora» agrega un intento a los que ya fallaron, sin esperar ni volver a contar tres.
  if (manual && ((sig.tipo === "cortar" && sig.motivo === "tres_intentos") || (sig.tipo === "esperar" && !sig.comprobando))) sig = { tipo: "enviar", numero: previos.length + 1 };
  if (sig.tipo === "salio") {
    if (await repo.cambiarEstado(c.id, ["approved"], { state: "sent", state_reason: null, sent_message_id: sig.intento.messageId, sent_at: sig.intento.cuando })) r.enviadas++;
    return;
  }
  if (sig.tipo === "cortar") {
    if (await repo.cambiarEstado(c.id, ["approved"], { state: "failed", state_reason: sig.motivo })) r.falladasAlEnviar++;
    return;
  }
  if (sig.tipo === "esperar" && sig.comprobando) {
    // Pudo haber salido: se espera la respuesta aunque se pase el margen, para no darlo por fallado.
    r.esperando++;
    return;
  }
  const hoy = fechaLocalDe(now, d.timezone);
  const inicioDelDia = instanteDoSlot(hoy, "00:00", d.timezone) ?? now;
  const decision = decidirEnvio({
    now,
    run: { state: c.state, scheduledFor: c.scheduledFor },
    destino: { paused: d.paused, dailyCap: d.dailyCap, timezone: d.timezone, sendUntilMin: d.sendUntil ? minutosDoDia(d.sendUntil) : null },
    funcionAtiva: true, // el cron solo recorre organizaciones con la función encendida
    grupoLigado: d.group.enabled,
    enviadasHoje: await repo.enviadasHoy(d.id, fechaLocalComoTexto(hoy)),
    manuaisHoje: await repo.manualesHoy(d, inicioDelDia),
    janela: VENTANA_HORARIA,
    toleranciaMin: TOLERANCIA_MIN,
  });
  if (!decision.enviar) {
    if (sig.tipo === "esperar" && decision.motivo === "corrida_vencida") {
      // Se acabó el margen esperando el próximo intento.
      if (await repo.cambiarEstado(c.id, ["approved"], { state: "failed", state_reason: "envio_rechazado" })) r.falladasAlEnviar++;
    } else if (decision.motivo === "corrida_vencida" && !manual && sig.tipo === "enviar" && sig.numero > 1) {
      if (await repo.cambiarEstado(c.id, ["approved"], { state: "failed", state_reason: "envio_rechazado" })) r.falladasAlEnviar++;
    } else if (decision.terminal) {
      const estado: EstadoDeCorrida = decision.motivo === "corrida_vencida" ? "expired" : "skipped";
      if (await repo.cambiarEstado(c.id, ["approved"], { state: estado, state_reason: decision.motivo })) r.vencidas++;
    } else r.esperando++;
    return;
  }
  const contenido = conteudoDePublicacaoSchema.safeParse(c.content);
  if (!contenido.success) {
    await repo.cambiarEstado(c.id, ["approved"], { state: "failed", state_reason: "contenido_invalido" });
    r.falladasAlEnviar++;
    return;
  }
  if (sig.tipo === "esperar") {
    r.esperando++;
    return;
  }
  // Con el número desconectado `ritmo` no da permiso: se espera sin gastar un intento.
  if (!(await fx.ritmo(d, now))) {
    r.esperando++;
    return;
  }
  // Reservar la corrida ANTES de enviar: si otra pasada la tomó, esta no envía.
  if (!(await repo.cambiarEstado(c.id, ["approved"], { state: "sending" }))) return;
  try {
    const res = await fx.enviarAlGrupo(d, c, contenido.data, sig.numero);
    if (res.resultado === "salio") {
      await repo.cambiarEstado(c.id, ["sending"], { state: "sent", state_reason: null, sent_message_id: res.messageId, sent_at: now });
      r.enviadas++;
      return;
    }
    logger.warn("publicaciones.intento_sin_exito", { corrida_id: c.id, intento: sig.numero, resultado: res.resultado });
    if (res.resultado === "fallo" && (manual || sig.numero >= INTENTOS_MAX)) {
      await repo.cambiarEstado(c.id, ["sending"], { state: "failed", state_reason: manual ? "envio_manual_fallo" : "tres_intentos", sent_message_id: res.messageId });
      r.falladasAlEnviar++;
      return;
    }
    // Vuelve a «aprobada»: la pasada que corresponda reintenta, o comprueba si igual salió.
    await repo.cambiarEstado(c.id, ["sending"], { state: "approved", state_reason: res.resultado === "fallo" ? "reintentando" : "comprobando" });
    r.esperando++;
  } catch (e) {
    // El envío ni llegó a registrarse (organización suspendida, grupo sin conversación): reintentar no lo arregla.
    logger.error("publicaciones.envio_no_iniciado", { corrida_id: c.id, error: e instanceof Error ? e.message : String(e) });
    await repo.cambiarEstado(c.id, ["sending"], { state: "failed", state_reason: "error_al_enviar" });
    r.falladasAlEnviar++;
  }
}

const ABIERTOS: readonly EstadoDeCorrida[] = ["preparing", "awaiting_approval", "approved", "sending"];
const MOTIVO_CORTO: Record<string, string> = {
  sin_aprobacion_a_tiempo: "no se pudo pedir la aprobación a tiempo",
  envio_manual_fallo: "WhatsApp volvió a fallar al enviarla a mano",
  tres_intentos: "WhatsApp falló en los 3 intentos",
  envio_rechazado: "WhatsApp falló y se pasó la hora",
  sin_confirmar: "WhatsApp no contestó: mirá el grupo, puede haber salido",
  corrida_vencida: "WhatsApp estuvo desconectado u ocupado y se pasó la hora",
  vista_previa_no_enviada: "no se pudo mandar la vista previa",
  tope_diario: "el grupo ya tenía el máximo del día",
  fora_do_horario_do_grupo: "pasó la hora límite del grupo",
};

/** Los lotes (horario y fecha) que terminaron con algo sin salir y hay que avisar ahora. */
export function lotesConFalla(corridas: readonly CorridaConFinal[], now: Date): Map<string, CorridaConFinal[]> {
  const lotes = new Map<string, CorridaConFinal[]>();
  for (const c of corridas) if (c.slotId) lotes.set(`${c.slotId}:${c.localDate}`, [...(lotes.get(`${c.slotId}:${c.localDate}`) ?? []), c]);
  for (const [k, cs] of lotes) {
    const fallas = cs.filter((c) => ["failed", "expired", "skipped"].includes(c.state) && c.motivo !== "marca_en_pausa");
    const reciente = cs.some((c) => now.getTime() - c.actualizada.getTime() <= AVISO_DE_FALLA_MIN * 60_000);
    if (fallas.length === 0 || !reciente || cs.some((c) => ABIERTOS.includes(c.state))) lotes.delete(k);
  }
  return lotes;
}

/** Un solo mensaje por conversación de aprobación, aunque fallen los 9 grupos o dos campañas. */
async function avisarLoQueNoSalio(repo: Repo, fx: Efectos, organizationId: string, destinos: readonly DestinoActivo[], now: Date): Promise<void> {
  const ayer = new Date(now.getTime() - 24 * 3600_000);
  const zona = destinos[0]?.timezone;
  if (!zona) return;
  const lotes = lotesConFalla(await repo.corridasConFinal(organizationId, fechaLocalComoTexto(fechaLocalDe(ayer, zona))), now);
  if (lotes.size === 0) return;
  const previos = await repo.avisosDeFalla(organizationId, ayer);
  const porChat = new Map<string, { d: DestinoActivo; slot: SlotDeDestino; claves: string[]; partes: string[]; fallidos: number }>();
  for (const [clave, cs] of lotes) {
    const antes = previos.get(clave);
    if (antes?.avisado || (antes?.fallidos ?? 0) >= INTENTOS_MAX) continue;
    const d = destinos.find((x) => x.id === cs[0]!.destinationId);
    const slot = d?.slots.find((x) => x.id === cs[0]!.slotId);
    const conv = d && slot ? conversacionDeAprobacion(d, slot) : null;
    if (!d || !slot || !conv) continue;
    const hora = new Intl.DateTimeFormat("es-AR", { timeZone: d.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(Math.min(...cs.map((c) => c.scheduledFor.getTime()))));
    const salieron = cs.filter((c) => c.state === "sent").length;
    const porMotivo = new Map<string, string[]>();
    for (const c of cs) if (["failed", "expired", "skipped"].includes(c.state)) {
      const m = MOTIVO_CORTO[c.motivo ?? ""] ?? "no se pudo preparar";
      porMotivo.set(m, [...(porMotivo.get(m) ?? []), destinos.find((x) => x.id === c.destinationId)?.name ?? "un grupo"]);
    }
    const parte = [`«${slot.campaign_name}» de las ${hora}: salió en ${salieron} de ${cs.length} ${cs.length === 1 ? "grupo" : "grupos"}.`, ...[...porMotivo].map(([m, gs]) => `• ${gs.join(", ")}: ${m}`)].join("\n");
    const x = porChat.get(conv) ?? { d, slot, claves: [], partes: [], fallidos: 0 };
    x.claves.push(clave);
    x.partes.push(parte);
    x.fallidos = Math.max(x.fallidos, antes?.fallidos ?? 0);
    porChat.set(conv, x);
  }
  for (const x of porChat.values()) await fx.avisarFallas(x.d, x.slot, x.claves, `⚠️ No salió todo\n\n${x.partes.join("\n\n")}\n\nEl detalle está en Publicaciones › Resultados.`, x.fallidos + 1);
}

/**
 * Un NO que llega cuando la publicación ya está aprobada (por OK o porque nadie respondió) frena los
 * grupos que todavía no la recibieron. Lo que ya salió no se puede borrar. «Enviar ahora» no se frena:
 * lo pidió una persona después.
 */
async function frenadaPorUnNo(repo: Repo, fx: Efectos, destinos: readonly DestinoActivo[], d: DestinoActivo, c: CorridaFila, now: Date, r: Resultado): Promise<boolean> {
  if (horaManual(c.motivo) || !c.previewMessageId) return false;
  const slot = d.slots.find((s) => s.id === c.slotId);
  const conv = slot ? conversacionDeAprobacion(d, slot) : null;
  if (!slot || !conv) return false;
  const respuestas = await repo.respuestasA(conv, c.previewMessageId, new Date(c.scheduledFor.getTime() - 24 * 3600_000));
  if (!respuestas.some((t) => interpretarRespuesta(t) === "rechazar")) return false;
  if (await repo.cambiarEstado(c.id, ["approved"], { state: "rejected", state_reason: "rechazada_por_el_aprobador" })) {
    r.rechazadas++;
    try {
      await fx.avisarDecision(d, slot, c, "rechazar", `❌ Frenada: «${slot.campaign_name}» no sale en los grupos que todavía no la recibieron.`);
    } catch (e) {
      logger.warn("publicaciones.aviso_de_decision_fallido", { corrida_id: c.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return true;
}

/**
 * La marca de la corrida está en pausa (o la corrida quedó dentro de una pausa ya retomada): no se
 * prepara, no se lee la aprobación y no se manda. Mientras la pausa sigue y todavía hay tiempo,
 * espera; si ya no hay tiempo, o el horario pasó durante la pausa, vence: no sale tarde.
 */
async function frenadaPorLaMarca(repo: Repo, d: DestinoActivo, c: CorridaFila, now: Date, r: Resultado): Promise<boolean> {
  const marca = d.slots.find((s) => s.id === c.slotId)?.marca ?? null;
  const enPausa = marcaEnPausa(marca, now, d.timezone);
  if (!enPausa && !quedoEnLaPausa(marca, c.scheduledFor)) return false;
  if (enPausa && dentro(now, c) && now.getTime() < c.scheduledFor.getTime()) {
    r.esperando++;
    return true;
  }
  if (await repo.cambiarEstado(c.id, ["preparing", "awaiting_approval", "approved"], { state: "expired", state_reason: "marca_en_pausa" })) r.vencidas++;
  return true;
}

/** Una pasada completa sobre todas las organizaciones que encendieron la función. */
export async function rodarPublicaciones(repo: Repo, fx: Efectos, now: Date): Promise<Resultado> {
  const r = vacio();
  for (const orgId of await repo.orgsConFuncion()) {
    const destinos = await repo.destinos(orgId);
    for (const d of destinos) await crearLasDelDia(repo, d, now, r);
    const porId = new Map(destinos.map((d) => [d.id, d]));
    // Un reinicio en medio de un envío: vuelve a «aprobada» y los intentos dicen si salió o no.
    for (const c of await repo.corridasTrabadas(orgId, new Date(now.getTime() - TRABADA_MIN * 60_000))) await repo.cambiarEstado(c.id, ["sending"], { state: "approved", state_reason: "comprobando" });
    const abiertas = (await repo.corridasAbiertas(orgId)).sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
    for (const fila of abiertas) {
      // Un pedido de «Enviar ahora» se rige por su hora, no por la programada.
      const c = { ...fila, scheduledFor: horaManual(fila.motivo) ?? fila.scheduledFor };
      const d = porId.get(c.destinationId);
      if (!d) continue;
      if (await frenadaPorLaMarca(repo, d, c, now, r)) continue;
      if (c.state === "preparing") await preparar(repo, fx, d, c, now, r);
      else if (c.state === "awaiting_approval") await leerRespuesta(repo, fx, destinos, d, c, now, r);
      else if (c.state === "approved" && !(await frenadaPorUnNo(repo, fx, destinos, d, c, now, r))) await enviar(repo, fx, d, c, now, r);
    }
    try {
      await avisarLoQueNoSalio(repo, fx, orgId, destinos, now);
    } catch (e) {
      logger.warn("publicaciones.aviso_de_falla_fallido", { organization_id: orgId, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return r;
}
