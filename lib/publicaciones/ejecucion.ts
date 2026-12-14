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
import { decidirEnvio, marcaEnPausa, quedoEnLaPausa, type PausaDeMarca } from "./reglas";

// Una sola fuente para el motor y la pantalla (Hoy muestra cuándo llega la vista previa y cuándo vence).
import { MINUTOS_DE_PREPARO, TOLERANCIA_MIN } from "./plan";
export { MINUTOS_DE_PREPARO, TOLERANCIA_MIN };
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
  enviarVistaPrevia(destino: DestinoActivo, corrida: CorridaFila, contenido: ConteudoDePublicacao, rutaVistaPrevia: string | null, slot: SlotDeDestino): Promise<string>;
  enviarAlGrupo(destino: DestinoActivo, corrida: CorridaFila, contenido: ConteudoDePublicacao): Promise<{ messageId: string; fallo: boolean }>;
  /** Pide permiso al motor de ritmo del número; si lo da, queda registrado como envío. */
  ritmo(destino: DestinoActivo, now: Date): Promise<boolean>;
  /**
   * Responde en la conversación de aprobación, citando la vista previa, qué se decidió. Una sola
   * vez por vista previa y decisión (idempotente): las corridas hermanas que se deciden después
   * con la misma respuesta no repiten el aviso.
   */
  avisarDecision(destino: DestinoActivo, slot: SlotDeDestino, corrida: CorridaFila, decision: "aprobar" | "rechazar", texto: string): Promise<void>;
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
    const previewId = hermana ?? (await fx.enviarVistaPrevia(d, c, valido.data, rutaVistaPrevia, slot));
    if (await repo.cambiarEstado(c.id, ["preparing"], { state: "awaiting_approval", content: valido.data, preview_message_id: previewId })) r.preparadas++;
  } catch {
    return fallar("vista_previa_no_enviada");
  }
}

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
export function textoDelAviso(decision: "aprobar" | "rechazar", campana: string, grupos: ReadonlyArray<{ nombre: string; hora: Date }>, timezone: string): string {
  const hora = (h: Date) => new Intl.DateTimeFormat("es-AR", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(h);
  if (decision === "rechazar") {
    if (grupos.length === 1) return `❌ Rechazada: «${campana}» no se publica hoy a las ${hora(grupos[0]!.hora)} en el grupo ${grupos[0]!.nombre}.`;
    return `❌ Rechazada: «${campana}» no se publica hoy en ninguno de sus ${grupos.length} grupos.`;
  }
  if (grupos.length === 1) return `✅ Aprobada: «${campana}» se publica hoy a las ${hora(grupos[0]!.hora)} en el grupo ${grupos[0]!.nombre}.`;
  return [`✅ Aprobada: «${campana}» se publica hoy en ${grupos.length} grupos:`, ...grupos.map((g) => `• ${g.nombre}, ${hora(g.hora)}`)].join("\n");
}

async function avisar(fx: Efectos, destinos: readonly DestinoActivo[], d: DestinoActivo, slot: SlotDeDestino, c: CorridaFila, decision: "aprobar" | "rechazar"): Promise<void> {
  const grupos = gruposDeLaVistaPrevia(destinos, slot, c);
  if (grupos.length === 0) grupos.push({ nombre: d.name, hora: c.scheduledFor });
  try {
    await fx.avisarDecision(d, slot, c, decision, textoDelAviso(decision, slot.campaign_name, grupos, d.timezone));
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
        if (slot) await avisar(fx, destinos, d, slot, c, "aprobar");
      }
      return;
    }
    if (v === "rechazar") {
      if (await repo.cambiarEstado(c.id, ["awaiting_approval"], { state: "rejected", state_reason: "rechazada_por_el_aprobador" })) {
        r.rechazadas++;
        if (slot) await avisar(fx, destinos, d, slot, c, "rechazar");
      }
      return;
    }
  }
  r.esperando++;
}

async function enviar(repo: Repo, fx: Efectos, d: DestinoActivo, c: CorridaFila, now: Date, r: Resultado): Promise<void> {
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
    if (decision.terminal) {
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
  if (!(await fx.ritmo(d, now))) {
    r.esperando++;
    return;
  }
  // Reservar la corrida ANTES de enviar: si otra pasada la tomó, esta no envía.
  if (!(await repo.cambiarEstado(c.id, ["approved"], { state: "sending" }))) return;
  try {
    const res = await fx.enviarAlGrupo(d, c, contenido.data);
    if (res.fallo) {
      await repo.cambiarEstado(c.id, ["sending"], { state: "failed", state_reason: "envio_rechazado", sent_message_id: res.messageId });
      r.falladasAlEnviar++;
    } else {
      await repo.cambiarEstado(c.id, ["sending"], { state: "sent", sent_message_id: res.messageId, sent_at: now });
      r.enviadas++;
    }
  } catch {
    // No se reintenta solo: un envío que pudo haber salido y se repite es peor que uno que no sale.
    await repo.cambiarEstado(c.id, ["sending"], { state: "failed", state_reason: "error_al_enviar" });
    r.falladasAlEnviar++;
  }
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
    const abiertas = (await repo.corridasAbiertas(orgId)).sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
    for (const c of abiertas) {
      const d = porId.get(c.destinationId);
      if (!d) continue;
      if (await frenadaPorLaMarca(repo, d, c, now, r)) continue;
      if (c.state === "preparing") await preparar(repo, fx, d, c, now, r);
      else if (c.state === "awaiting_approval") await leerRespuesta(repo, fx, destinos, d, c, now, r);
      else if (c.state === "approved") await enviar(repo, fx, d, c, now, r);
    }
  }
  return r;
}
