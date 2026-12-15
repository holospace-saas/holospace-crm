/**
 * O SERVIÇO de publicações a grupos: o que a API faz com o banco.
 *
 * Todas as consultas filtram `organization_id` à mão (cliente de serviço bypassa RLS) e a
 * organização vem SEMPRE da sessão autenticada, nunca do body. Toda mutação deixa uma linha
 * de auditoria, sem a chave do site nem o texto das publicações.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { audit } from "@/lib/audit";
import { bufToBytea, encryptKey } from "@/lib/crypto/aes_gcm";
import { criarIngestDeGrupoDb } from "@/lib/grupos/ingest";

import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import { avisoYaEnviado, enviarAvisoDeMarca, type ResultadoDelAviso } from "./avisos-de-marca";
import { diaSemanaIso, fechaLocalComoTexto, fechaLocalDe, inicioDeLaSemana, minutosDoDia, minutosLocales } from "./calendario";
import { armarTexto, lerConteudo } from "./contenido";
import { FuenteError, leerFuente, resolverCelda } from "./fuente";
import { planDelDia, restantesDeLaMarca, textoDelAvisoDeMarca, type CampanaDelPlan, type CambioDeMarca, type EnvioDelDia } from "./plan";
import { VENTANA_HORARIA } from "./ejecucion";
import { motivoManual } from "./intentos";
import { marcaEnPausa } from "./reglas";
import type { CampanaEntrada, DestinoCambio, DestinoNuevo, FuenteNueva, FuentePausa } from "./schemas";

export type CodigoDeErro =
  | "grupo_nao_encontrado"
  | "grupo_desligado"
  | "fonte_nao_encontrada"
  | "destino_nao_encontrado"
  | "destino_ja_existe"
  | "campana_nao_encontrada"
  | "campana_ja_existe"
  | "horario_ocupado"
  | "grupo_aprobacion_invalido"
  | "contacto_nao_encontrado"
  | "aprobador_ja_existe"
  | "corrida_nao_encontrada"
  | "corrida_nao_pendente"
  | "fonte_ja_existe"
  | "erro_ao_gravar";

export class PublicacionError extends Error {
  constructor(readonly code: CodigoDeErro) {
    super(code);
    this.name = "PublicacionError";
  }
}

export interface Contexto {
  organizationId: string;
  actorUserId: string;
  requestId: string;
}

const UNICO = "23505";

function falhou(error: { code?: string } | null, quandoDuplica?: CodigoDeErro): never {
  if (error?.code === UNICO && quandoDuplica) throw new PublicacionError(quandoDuplica);
  throw new PublicacionError("erro_ao_gravar");
}

const FUSO_PADRAO = "America/Argentina/Buenos_Aires";

type FilaDeFuente = { id: string; name: string; base_url: string; enabled: boolean; created_at: string; paused: boolean; weekly_pause: boolean; resumed_at: string | null };

/** `en_pausa` ya resuelve la pausa de cada lunes: es lo que la pantalla muestra. */
function conPausa(f: FilaDeFuente, now: Date) {
  return { ...f, en_pausa: marcaEnPausa({ paused: f.paused, weeklyPause: f.weekly_pause, resumedAt: f.resumed_at ? new Date(f.resumed_at) : null }, now, FUSO_PADRAO) };
}

/** A chave nunca volta: a lista de fontes mostra só nome, endereço e a pausa da marca. */
export async function listarFuentes(db: SupabaseClient, organizationId: string, now = new Date()) {
  const { data, error } = await db
    .from("publication_sources")
    .select("id, name, base_url, enabled, created_at, paused, weekly_pause, resumed_at")
    .eq("organization_id", organizationId)
    .order("created_at");
  if (error) falhou(error);
  return ((data ?? []) as FilaDeFuente[]).map((f) => conPausa(f, now));
}

export type EstadoPor = "persona" | "regla_de_los_lunes" | null;

/**
 * Las marcas con su estado y DESDE CUÁNDO y POR QUIÉN, que es lo que la pantalla muestra junto a
 * la etiqueta. Sale de la propia fila (`resumed_at`, la regla de los lunes) y del registro de
 * auditoría (quién frenó o reanudó): no hay una segunda fuente de verdad que mantener.
 */
export async function listarMarcas(db: SupabaseClient, organizationId: string, now = new Date()) {
  const fuentes = await listarFuentes(db, organizationId, now);
  if (fuentes.length === 0) return [];
  const { data: eventos, error } = await db
    .from("api_audit_log")
    .select("resource_id, actor_user_id, metadata, created_at")
    .eq("organization_id", organizationId)
    .in("action", ["publicaciones.fuente_pausa", "publicaciones.marca_frenada_por_la_regla"])
    .in("resource_id", fuentes.map((f) => f.id))
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) falhou(error);
  const filas = (eventos ?? []) as Array<{ resource_id: string; actor_user_id: string | null; metadata: Record<string, unknown> | null; created_at: string }>;
  const nombres = await nomesDosAtendentesCom(db, organizationId, filas.map((e) => e.actor_user_id));
  const ultimo = (id: string, accion: string) => filas.find((e) => e.resource_id === id && e.metadata?.accion === accion);
  return fuentes.map((f) => {
    let desde: string | null = f.created_at;
    let quien: string | null = null;
    let por: EstadoPor = null;
    if (f.en_pausa && f.paused) {
      const e = ultimo(f.id, "pausar");
      desde = e?.created_at ?? null;
      quien = e?.actor_user_id ? (nombres.get(e.actor_user_id) ?? null) : null;
      por = "persona";
    } else if (f.en_pausa) {
      desde = inicioDeLaSemana(now, FUSO_PADRAO).toISOString();
      por = "regla_de_los_lunes";
    } else if (f.resumed_at) {
      const e = ultimo(f.id, "retomar");
      desde = f.resumed_at;
      quien = e?.actor_user_id ? (nombres.get(e.actor_user_id) ?? null) : null;
      por = "persona";
    }
    return { ...f, estado_desde: desde, estado_quien: quien, estado_por: por };
  });
}

/**
 * Pausar o retomar una marca, o encender su pausa de cada lunes. Retomar solo cambia algo si la
 * marca estaba en pausa: así un toque de más no hace vencer lo que ya estaba por salir.
 */
export async function cambiarPausaDeFuente(db: SupabaseClient, ctx: Contexto, fuenteId: string, cambio: FuentePausa, now = new Date()) {
  const { data: actual, error: errA } = await db
    .from("publication_sources")
    .select("id, name, base_url, enabled, created_at, paused, weekly_pause, resumed_at")
    .eq("organization_id", ctx.organizationId)
    .eq("id", fuenteId)
    .maybeSingle();
  if (errA) falhou(errA);
  if (!actual) throw new PublicacionError("fonte_nao_encontrada");
  const parche: { paused?: boolean; weekly_pause?: boolean; resumed_at?: string } = {};
  if (cambio.weekly_pause !== undefined) parche.weekly_pause = cambio.weekly_pause;
  if (cambio.accion === "pausar") parche.paused = true;
  if (cambio.accion === "retomar") {
    const f = actual as FilaDeFuente;
    const semanal = parche.weekly_pause ?? f.weekly_pause;
    if (marcaEnPausa({ paused: f.paused, weeklyPause: semanal, resumedAt: f.resumed_at ? new Date(f.resumed_at) : null }, now, FUSO_PADRAO)) {
      parche.paused = false;
      parche.resumed_at = now.toISOString();
    }
  }
  if (Object.keys(parche).length === 0) return conPausa(actual as FilaDeFuente, now);
  const { data, error } = await db
    .from("publication_sources")
    .update(parche)
    .eq("organization_id", ctx.organizationId)
    .eq("id", fuenteId)
    .select("id, name, base_url, enabled, created_at, paused, weekly_pause, resumed_at")
    .maybeSingle();
  if (error) falhou(error);
  if (!data) throw new PublicacionError("fonte_nao_encontrada");
  await audit({
    action: "publicaciones.fuente_pausa",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_source",
    resourceId: data.id,
    requestId: ctx.requestId,
    metadata: { accion: cambio.accion ?? null, paused: data.paused, weekly_pause: data.weekly_pause },
  });
  const despues = conPausa(data as FilaDeFuente, now);
  // Solo un cambio REAL de estado avisa por WhatsApp (encender la regla de los lunes no frena hoy).
  const antes = conPausa(actual as FilaDeFuente, now);
  let aviso: ResultadoDelAviso | null = null;
  if (antes.en_pausa !== despues.en_pausa) {
    const quien = (await nomesDosAtendentesCom(db, ctx.organizationId, [ctx.actorUserId])).get(ctx.actorUserId) ?? null;
    // Lo que todavía sale (al reanudar) o deja de salir (al frenar) se calcula con el estado de ANTES.
    const plan = await planDeHoy(db, ctx.organizationId, now, { [data.id]: antes });
    const cambioDeMarca: CambioDeMarca = despues.en_pausa ? "frenada" : "reanudada";
    const restantes = restantesDeLaMarca(plan, data.id, now);
    const texto = textoDelAvisoDeMarca(cambioDeMarca, data.name, quien, restantes);
    aviso = await enviarAvisoDeMarca(db, ctx.organizationId, data.id, texto, `publicaciones:marca:${data.id}:${cambioDeMarca}:${ctx.requestId}`);
  }
  return { ...despues, aviso };
}

export async function crearFuente(db: SupabaseClient, ctx: Contexto, entrada: FuenteNueva) {
  const c = encryptKey(entrada.api_key);
  const { data, error } = await db
    .from("publication_sources")
    .insert({
      organization_id: ctx.organizationId,
      name: entrada.name,
      base_url: entrada.base_url,
      api_key_encrypted: bufToBytea(c.ciphertext),
      api_key_iv: bufToBytea(c.iv),
      api_key_tag: bufToBytea(c.tag),
    })
    .select("id, name, base_url, enabled, created_at")
    .single();
  if (error || !data) falhou(error, "fonte_ja_existe");
  await audit({
    action: "publicaciones.fuente_creada",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_source",
    resourceId: data.id,
    requestId: ctx.requestId,
    metadata: { name: data.name },
  });
  return data;
}

export async function listarDestinos(db: SupabaseClient, organizationId: string) {
  const { data: destinos, error } = await db
    .from("publication_destinations")
    .select("*")
    .eq("organization_id", organizationId)
    .order("created_at");
  if (error) falhou(error);
  const filas = (destinos ?? []) as Array<Record<string, unknown> & { id: string; group_id: string }>;
  if (filas.length === 0) return [];
  const [gruposRes, targets] = await Promise.all([
    db.from("channel_session_groups").select("id, subject, group_chat_id, enabled").eq("organization_id", organizationId).in("id", filas.map((d) => d.group_id)),
    db.from("publication_campaign_targets").select("destination_id, campaign_id").eq("organization_id", organizationId).in("destination_id", filas.map((d) => d.id)),
  ]);
  if (gruposRes.error) falhou(gruposRes.error);
  if (targets.error) falhou(targets.error);
  const porGrupo = new Map((gruposRes.data ?? []).map((g: { id: string }) => [g.id, g]));
  const campanasIds = [...new Set((targets.data ?? []).map((t: { campaign_id: string }) => t.campaign_id))];
  let slots: Array<{ campaign_id: string; weekday: number; local_time: string; product_index: number | null }> = [];
  let campanas: Array<{ id: string; name: string; content_type: string; format: string; paused: boolean }> = [];
  if (campanasIds.length > 0) {
    const [sl, ca] = await Promise.all([
      db.from("publication_campaign_slots").select("campaign_id, weekday, local_time, product_index").eq("organization_id", organizationId).in("campaign_id", campanasIds),
      db.from("publication_campaigns").select("id, name, content_type, format, paused").eq("organization_id", organizationId).in("id", campanasIds),
    ]);
    if (sl.error) falhou(sl.error);
    if (ca.error) falhou(ca.error);
    slots = sl.data ?? [];
    campanas = ca.data ?? [];
  }
  // La grade de un grupo se CALCULA: es lo que resulta de las campañas que lo alcanzan.
  return filas.map((d) => {
    const ids = new Set((targets.data ?? []).filter((t: { destination_id: string }) => t.destination_id === d.id).map((t: { campaign_id: string }) => t.campaign_id));
    const llega = campanas
      .filter((c) => ids.has(c.id))
      .map((c) => ({ ...c, slots: slots.filter((x) => x.campaign_id === c.id).map((x) => ({ weekday: x.weekday, local_time: String(x.local_time).slice(0, 5), product_index: x.product_index })) }));
    return { ...d, group: porGrupo.get(d.group_id) ?? null, campaigns: llega };
  });
}

export async function crearDestino(db: SupabaseClient, ctx: Contexto, entrada: DestinoNuevo) {
  const { data: grupo, error: erroGrupo } = await db
    .from("channel_session_groups")
    .select("id, channel_session_id, enabled, group_chat_id, subject, contact_id, conversation_id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", entrada.group_id)
    .maybeSingle();
  if (erroGrupo) falhou(erroGrupo);
  if (!grupo) throw new PublicacionError("grupo_nao_encontrado");
  // Só se publica num grupo que a organização já ligou em Conexões › Grupos.
  if (!grupo.enabled) throw new PublicacionError("grupo_desligado");
  // La conversación del grupo nace con el primer mensaje que llega; publicar no puede esperar a eso.
  if (!grupo.conversation_id) await asegurarConversacionDelGrupo(db, ctx.organizationId, grupo);

  const { data, error } = await db
    .from("publication_destinations")
    .insert({
      organization_id: ctx.organizationId,
      channel_session_id: grupo.channel_session_id,
      group_id: grupo.id,
      name: entrada.name,
      daily_cap: entrada.daily_cap,
      timezone: entrada.timezone,
    })
    .select("id, name, daily_cap, timezone, paused, group_id")
    .single();
  if (error || !data) falhou(error, "destino_ja_existe");
  await audit({
    action: "publicaciones.destino_creado",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_destination",
    resourceId: data.id,
    requestId: ctx.requestId,
    metadata: { group_id: data.group_id, daily_cap: data.daily_cap },
  });
  return data;
}

async function asegurarConversacionDelGrupo(
  db: SupabaseClient,
  organizationId: string,
  g: { id: string; channel_session_id: string; group_chat_id: string; subject: string | null; contact_id: string | null },
) {
  const ingest = criarIngestDeGrupoDb(db);
  const contactId = g.contact_id ?? (await ingest.criarContatoDoGrupo(organizationId, g.group_chat_id, g.subject));
  const conversationId = await ingest.criarConversaDoGrupo(organizationId, g.channel_session_id, contactId, g.group_chat_id, new Date().toISOString());
  await ingest.vincular(organizationId, g.id, contactId, conversationId);
}

/**
 * El grupo donde se pide la aprobación: encendido en Conexiones › Grupos, del mismo número que
 * los grupos de destino y NUNCA uno de ellos (la vista previa no puede salir donde se publica).
 */
async function conferirGrupoDeAprobacion(db: SupabaseClient, organizationId: string, grupoId: string, destinoIds: string[]) {
  const { data: g, error } = await db
    .from("channel_session_groups")
    .select("id, channel_session_id, group_chat_id, subject, contact_id, conversation_id, enabled")
    .eq("organization_id", organizationId)
    .eq("id", grupoId)
    .maybeSingle();
  if (error) falhou(error);
  if (!g || !g.enabled) throw new PublicacionError("grupo_aprobacion_invalido");
  const { data: destinos, error: errD } = await db.from("publication_destinations").select("group_id, channel_session_id").eq("organization_id", organizationId).in("id", destinoIds);
  if (errD) falhou(errD);
  const filas = (destinos ?? []) as Array<{ group_id: string; channel_session_id: string }>;
  if (filas.some((d) => d.group_id === grupoId || d.channel_session_id !== g.channel_session_id)) throw new PublicacionError("grupo_aprobacion_invalido");
  if (!g.conversation_id) await asegurarConversacionDelGrupo(db, organizationId, g);
}

async function conferirFuente(db: SupabaseClient, organizationId: string, sourceId: string) {
  const { data, error } = await db
    .from("publication_sources")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("id", sourceId)
    .maybeSingle();
  if (error) falhou(error);
  if (!data) throw new PublicacionError("fonte_nao_encontrada");
}

export async function actualizarDestino(db: SupabaseClient, ctx: Contexto, destinoId: string, cambio: DestinoCambio) {
  const { data, error } = await db
    .from("publication_destinations")
    .update(cambio)
    .eq("organization_id", ctx.organizationId)
    .eq("id", destinoId)
    .select("id, name, daily_cap, timezone, paused, send_until")
    .maybeSingle();
  if (error) falhou(error);
  if (!data) throw new PublicacionError("destino_nao_encontrado");
  await audit({
    action: "publicaciones.destino_updated",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_destination",
    resourceId: data.id,
    requestId: ctx.requestId,
    metadata: { campos: Object.keys(cambio), paused: data.paused },
  });
  return data;
}

/** Saca un grupo de Publicaciones (el grupo sigue encendido en Conexiones). Se va de las campañas; las corridas viejas conservan su historial. */
export async function quitarDestino(db: SupabaseClient, ctx: Contexto, destinoId: string) {
  const { data, error } = await db.from("publication_destinations").delete().eq("organization_id", ctx.organizationId).eq("id", destinoId).select("id, name");
  if (error) falhou(error);
  if (!data || data.length === 0) throw new PublicacionError("destino_nao_encontrado");
  await audit({
    action: "publicaciones.destino_quitado",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_destination",
    resourceId: destinoId,
    requestId: ctx.requestId,
    metadata: { name: (data[0] as { name?: string }).name ?? null },
  });
}

/** Lista las campañas con sus horarios y grupos. */
export async function listarCampanas(db: SupabaseClient, organizationId: string) {
  const { data: campanas, error } = await db.from("publication_campaigns").select("*").eq("organization_id", organizationId).order("created_at");
  if (error) falhou(error);
  const filas = (campanas ?? []) as Array<{ id: string }>;
  if (filas.length === 0) return [];
  const ids = filas.map((c) => c.id);
  const [slots, targets] = await Promise.all([
    db.from("publication_campaign_slots").select("id, campaign_id, weekday, local_time, product_index").eq("organization_id", organizationId).in("campaign_id", ids).order("weekday").order("local_time"),
    db.from("publication_campaign_targets").select("id, campaign_id, destination_id, list_ref, position").eq("organization_id", organizationId).in("campaign_id", ids).order("position"),
  ]);
  if (slots.error) falhou(slots.error);
  if (targets.error) falhou(targets.error);
  return filas.map((c) => ({
    ...c,
    slots: (slots.data ?? []).filter((x: { campaign_id: string }) => x.campaign_id === c.id).map((x) => ({ ...x, local_time: String(x.local_time).slice(0, 5) })),
    targets: (targets.data ?? []).filter((x: { campaign_id: string }) => x.campaign_id === c.id),
  }));
}

/**
 * Crea (id nulo) o reemplaza una campaña. Un grupo no puede recibir dos campañas el mismo día
 * a la misma hora: se rechaza al guardar, con el horario a la vista. Sin transacción en el
 * cliente: se graban (upsert) los horarios y grupos nuevos y después se borran los que sobran,
 * así un fallo a mitad deja la definición vieja completa o con de más, nunca vacía.
 */
export async function guardarCampana(db: SupabaseClient, ctx: Contexto, campanaId: string | null, e: CampanaEntrada) {
  if (e.source_id) await conferirFuente(db, ctx.organizationId, e.source_id);
  const destinoIds = e.targets.map((t) => t.destination_id);
  const { data: destinos, error: errD } = await db.from("publication_destinations").select("id").eq("organization_id", ctx.organizationId).in("id", destinoIds);
  if (errD) falhou(errD);
  if ((destinos ?? []).length !== destinoIds.length) throw new PublicacionError("destino_nao_encontrado");

  if (e.approval_group_id) await conferirGrupoDeAprobacion(db, ctx.organizationId, e.approval_group_id, destinoIds);

  // Choque de horarios con OTRAS campañas en los mismos grupos.
  const { data: ajenos, error: errT } = await db.from("publication_campaign_targets").select("campaign_id").eq("organization_id", ctx.organizationId).in("destination_id", destinoIds);
  if (errT) falhou(errT);
  const otras = [...new Set((ajenos ?? []).map((t: { campaign_id: string }) => t.campaign_id))].filter((id) => id !== campanaId);
  if (otras.length > 0) {
    const { data: ocupados, error: errS } = await db.from("publication_campaign_slots").select("weekday, local_time").eq("organization_id", ctx.organizationId).in("campaign_id", otras);
    if (errS) falhou(errS);
    const usados = new Set((ocupados ?? []).map((x: { weekday: number; local_time: string }) => `${x.weekday}|${String(x.local_time).slice(0, 5)}`));
    if (e.slots.some((h) => usados.has(`${h.weekday}|${h.local_time}`))) throw new PublicacionError("horario_ocupado");
  }

  const cabecera = {
    source_id: e.source_id,
    name: e.name,
    content_type: e.content_type,
    format: e.format,
    header_text: e.header_text,
    footer_text: e.footer_text,
    approval_mode: e.approval_mode,
    approval_group_id: e.approval_group_id,
    stagger_minutes: e.stagger_minutes,
    paused: e.paused,
  };
  let id = campanaId;
  if (id) {
    const { data, error } = await db.from("publication_campaigns").update(cabecera).eq("organization_id", ctx.organizationId).eq("id", id).select("id").maybeSingle();
    if (error) falhou(error, "campana_ja_existe");
    if (!data) throw new PublicacionError("campana_nao_encontrada");
  } else {
    const { data, error } = await db.from("publication_campaigns").insert({ ...cabecera, organization_id: ctx.organizationId }).select("id").single();
    if (error || !data) falhou(error, "campana_ja_existe");
    id = data.id as string;
  }

  const { error: errUpS } = await db.from("publication_campaign_slots").upsert(
    e.slots.map((h) => ({ organization_id: ctx.organizationId, campaign_id: id, weekday: h.weekday, local_time: h.local_time, product_index: h.product_index })),
    { onConflict: "campaign_id,weekday,local_time" },
  );
  if (errUpS) falhou(errUpS);
  const { error: errUpT } = await db.from("publication_campaign_targets").upsert(
    e.targets.map((t, i) => ({ organization_id: ctx.organizationId, campaign_id: id, destination_id: t.destination_id, list_ref: t.list_ref, position: i })),
    { onConflict: "campaign_id,destination_id" },
  );
  if (errUpT) falhou(errUpT);

  const { data: slotsActuales, error: errLS } = await db.from("publication_campaign_slots").select("id, weekday, local_time").eq("organization_id", ctx.organizationId).eq("campaign_id", id);
  if (errLS) falhou(errLS);
  const claves = new Set(e.slots.map((h) => `${h.weekday}|${h.local_time}`));
  const sobranSlots = (slotsActuales ?? []).filter((x) => !claves.has(`${x.weekday}|${String(x.local_time).slice(0, 5)}`)).map((x) => x.id);
  if (sobranSlots.length > 0) {
    const { error } = await db.from("publication_campaign_slots").delete().eq("organization_id", ctx.organizationId).eq("campaign_id", id).in("id", sobranSlots);
    if (error) falhou(error);
  }
  const { error: errBT } = await db.from("publication_campaign_targets").delete().eq("organization_id", ctx.organizationId).eq("campaign_id", id).not("destination_id", "in", `(${destinoIds.join(",")})`);
  if (errBT) falhou(errBT);

  await audit({
    action: "publicaciones.campana_guardada",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_campaign",
    resourceId: id,
    requestId: ctx.requestId,
    metadata: { creada: campanaId === null, horarios: e.slots.length, grupos: e.targets.length, formato: e.format, paused: e.paused },
  });
  return { id };
}

export async function pausarCampana(db: SupabaseClient, ctx: Contexto, campanaId: string, paused: boolean) {
  const { data, error } = await db.from("publication_campaigns").update({ paused }).eq("organization_id", ctx.organizationId).eq("id", campanaId).select("id").maybeSingle();
  if (error) falhou(error);
  if (!data) throw new PublicacionError("campana_nao_encontrada");
  await audit({
    action: "publicaciones.campana_guardada",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_campaign",
    resourceId: campanaId,
    requestId: ctx.requestId,
    metadata: { paused },
  });
  return { id: data.id, paused };
}

export async function eliminarCampana(db: SupabaseClient, ctx: Contexto, campanaId: string) {
  const { data, error } = await db.from("publication_campaigns").delete().eq("organization_id", ctx.organizationId).eq("id", campanaId).select("id, name");
  if (error) falhou(error);
  if (!data || data.length === 0) throw new PublicacionError("campana_nao_encontrada");
  await audit({
    action: "publicaciones.campana_eliminada",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_campaign",
    resourceId: campanaId,
    requestId: ctx.requestId,
    metadata: { name: (data[0] as { name?: string }).name ?? null },
  });
}

/** Lee el interruptor. Cualquier valor que no sea el booleano `true` es "apagada". */
export function funcionActiva(settings: unknown): boolean {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  const p = (settings as Record<string, unknown>).publicaciones;
  if (!p || typeof p !== "object" || Array.isArray(p)) return false;
  return (p as Record<string, unknown>).enabled === true;
}


export async function listarAprobadores(db: SupabaseClient, organizationId: string) {
  const { data, error } = await db
    .from("publication_approvers")
    .select("id, contact_id, created_at, contacts(name, display_name)")
    .eq("organization_id", organizationId)
    .order("created_at");
  if (error) falhou(error);
  return data ?? [];
}

export async function agregarAprobador(db: SupabaseClient, ctx: Contexto, contactId: string) {
  const { data: contacto, error: e2 } = await db.from("contacts").select("id").eq("organization_id", ctx.organizationId).eq("id", contactId).maybeSingle();
  if (e2) falhou(e2);
  if (!contacto) throw new PublicacionError("contacto_nao_encontrado");
  const { data, error } = await db
    .from("publication_approvers")
    .insert({ organization_id: ctx.organizationId, contact_id: contactId })
    .select("id, contact_id")
    .single();
  if (error || !data) falhou(error, "aprobador_ja_existe");
  await audit({
    action: "publicaciones.aprobador_agregado",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_approver",
    resourceId: data.id,
    requestId: ctx.requestId,
    metadata: { contact_id: contactId },
  });
  return data;
}

export async function quitarAprobador(db: SupabaseClient, ctx: Contexto, contactId: string) {
  const { data, error } = await db
    .from("publication_approvers")
    .delete()
    .eq("organization_id", ctx.organizationId)
    .eq("contact_id", contactId)
    .select("id");
  if (error) falhou(error);
  if (!data || data.length === 0) throw new PublicacionError("contacto_nao_encontrado");
  await audit({
    action: "publicaciones.aprobador_quitado",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_approver",
    resourceId: data[0]?.id,
    requestId: ctx.requestId,
    metadata: { contact_id: contactId },
  });
}

/** Corridas recientes de la organización (hoy y últimos días), con campaña y grupo. Sin el contenido completo. */
export async function listarCorridas(db: SupabaseClient, organizationId: string, desdeFecha: string) {
  const { data, error } = await db
    .from("publication_runs")
    .select("id, destination_id, campaign_slot_id, local_date, scheduled_for, state, state_reason, approved_at, sent_at, content")
    .eq("organization_id", organizationId)
    .gte("local_date", desdeFecha)
    .order("scheduled_for", { ascending: false })
    .limit(200);
  if (error) falhou(error);
  const filas = data ?? [];
  const slotIds = [...new Set(filas.map((r) => r.campaign_slot_id).filter((x): x is string => !!x))];
  const nombres = new Map<string, { campaign_id: string; campaign_name: string }>();
  if (slotIds.length > 0) {
    const { data: sl, error: e1 } = await db.from("publication_campaign_slots").select("id, campaign_id").eq("organization_id", organizationId).in("id", slotIds);
    if (e1) falhou(e1);
    const camIds = [...new Set((sl ?? []).map((x: { campaign_id: string }) => x.campaign_id))];
    const { data: ca, error: e2 } = await db.from("publication_campaigns").select("id, name").eq("organization_id", organizationId).in("id", camIds);
    if (e2) falhou(e2);
    const porCampana = new Map((ca ?? []).map((c: { id: string; name: string }) => [c.id, c.name]));
    for (const x of sl ?? []) nombres.set(x.id, { campaign_id: x.campaign_id, campaign_name: porCampana.get(x.campaign_id) ?? "" });
  }
  // La pieza (imagen o reel) vive en el almacenamiento privado: la pantalla la ve con un enlace que vence.
  const conPieza = await Promise.all(
    filas.map(async (r) => {
      const a = (r.content as { arquivos?: Array<{ storage_path?: string; mime?: string }> } | null)?.arquivos?.[0];
      if (!a?.storage_path) return { ...r, pieza_url: null as string | null, pieza_mime: null as string | null };
      const { data: firmada } = await db.storage.from("whatsapp-media").createSignedUrl(a.storage_path, 3600);
      return { ...r, pieza_url: firmada?.signedUrl ?? null, pieza_mime: a.mime ?? null };
    }),
  );
  return conPieza.map((r) => ({ ...r, ...(r.campaign_slot_id ? nombres.get(r.campaign_slot_id) : undefined) }));
}

/**
 * Aprobar o rechazar a mano desde la pantalla (alternativa a responder por WhatsApp).
 * Compare-and-set: solo cambia si la corrida sigue esperando aprobación; si el cron o el
 * aprobador la resolvieron antes, queda 409 y no se pisa nada.
 */
export async function resolverCorrida(db: SupabaseClient, ctx: Contexto, corridaId: string, decision: "aprobar" | "rechazar") {
  const parche =
    decision === "aprobar"
      ? { state: "approved", approved_at: new Date().toISOString() }
      : { state: "rejected", state_reason: "rechazada_en_pantalla" };
  const { data, error } = await db
    .from("publication_runs")
    .update(parche)
    .eq("organization_id", ctx.organizationId)
    .eq("id", corridaId)
    .eq("state", "awaiting_approval")
    .select("id, state");
  if (error) falhou(error);
  if (!data || data.length === 0) {
    const { data: existe } = await db.from("publication_runs").select("id").eq("organization_id", ctx.organizationId).eq("id", corridaId).maybeSingle();
    throw new PublicacionError(existe ? "corrida_nao_pendente" : "corrida_nao_encontrada");
  }
  await audit({
    action: "publicaciones.corrida_resuelta",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_run",
    resourceId: corridaId,
    requestId: ctx.requestId,
    metadata: { decision },
  });
  return data[0];
}


/** Se puede mandar a mano lo que seguro no salió. «Sin confirmar» no: pudo haber salido. Lo rechazado o en pausa, tampoco. */
export function esReenviable(state: string, motivo: string | null): boolean {
  return ["failed", "expired", "skipped"].includes(state) && motivo !== "sin_confirmar" && motivo !== "marca_en_pausa";
}

export interface EnvioPedido {
  corridaId: string;
  grupo: string;
  /** A qué hora sale (ISO), o `null` si no se puede. */
  sale: string | null;
  motivo: "ya_no_corresponde" | "grupo_en_pausa" | "marca_en_pausa" | "fuera_de_hora" | null;
}

/**
 * «Enviar ahora»: lo que no salió hoy vuelve al motor, aprobado por quien toca el botón, con un solo
 * intento por grupo y separado como la campaña. Cada grupo se valida aparte: el que no puede dice por
 * qué y no frena a los demás. Compare-and-set: dos toques seguidos no lo mandan dos veces.
 */
export async function enviarAhora(db: SupabaseClient, ctx: Contexto, corridaIds: readonly string[], now = new Date()): Promise<EnvioPedido[]> {
  const hoy = fechaLocalComoTexto(fechaLocalDe(now, FUSO_PADRAO));
  const [rc, rd, rs, rca, fuentes] = await Promise.all([
    db.from("publication_runs").select("id, destination_id, campaign_slot_id, local_date, scheduled_for, state, state_reason, content, approved_at").eq("organization_id", ctx.organizationId).in("id", [...corridaIds]).order("scheduled_for"),
    db.from("publication_destinations").select("id, name, paused, send_until").eq("organization_id", ctx.organizationId),
    db.from("publication_campaign_slots").select("id, campaign_id").eq("organization_id", ctx.organizationId),
    db.from("publication_campaigns").select("id, source_id, stagger_minutes").eq("organization_id", ctx.organizationId),
    listarFuentes(db, ctx.organizationId, now),
  ]);
  for (const r of [rc, rd, rs, rca]) if (r.error) falhou(r.error);
  const corridas = (rc.data ?? []) as Array<{ id: string; destination_id: string; campaign_slot_id: string | null; local_date: string; state: string; state_reason: string | null; content: unknown; approved_at: string | null }>;
  if (corridas.length === 0) throw new PublicacionError("corrida_nao_encontrada");
  const destinos = new Map(((rd.data ?? []) as Array<{ id: string; name: string; paused: boolean; send_until: string | null }>).map((d) => [d.id, d]));
  const campanaDeSlot = new Map(((rs.data ?? []) as Array<{ id: string; campaign_id: string }>).map((s) => [s.id, s.campaign_id]));
  const campanas = new Map(((rca.data ?? []) as Array<{ id: string; source_id: string | null; stagger_minutes: number }>).map((c) => [c.id, c]));
  const out: EnvioPedido[] = [];
  let turno = 0;
  for (const c of corridas) {
    const d = destinos.get(c.destination_id);
    const campana = campanas.get(campanaDeSlot.get(c.campaign_slot_id ?? "") ?? "");
    const sale = new Date(now.getTime() + turno * (campana?.stagger_minutes || 3) * 60_000);
    const minutos = minutosLocales(sale, FUSO_PADRAO);
    const motivo: EnvioPedido["motivo"] =
      !d || c.local_date !== hoy || !esReenviable(c.state, c.state_reason) || !lerConteudo(c.content) ? "ya_no_corresponde"
      : d.paused ? "grupo_en_pausa"
      : fuentes.find((f) => f.id === campana?.source_id)?.en_pausa ? "marca_en_pausa"
      : minutos < VENTANA_HORARIA.desde * 60 || minutos >= VENTANA_HORARIA.ate * 60 || (d.send_until && minutos >= (minutosDoDia(String(d.send_until).slice(0, 5)) ?? 24 * 60)) ? "fuera_de_hora"
      : null;
    if (motivo) {
      out.push({ corridaId: c.id, grupo: d?.name ?? "-", sale: null, motivo });
      continue;
    }
    const { data, error } = await db
      .from("publication_runs")
      .update({ state: "approved", state_reason: motivoManual(sale), approved_at: c.approved_at ?? now.toISOString() })
      .eq("organization_id", ctx.organizationId)
      .eq("id", c.id)
      .eq("state", c.state)
      .select("id");
    if (error) falhou(error);
    if ((data ?? []).length === 0) {
      out.push({ corridaId: c.id, grupo: d!.name, sale: null, motivo: "ya_no_corresponde" });
      continue;
    }
    turno++;
    out.push({ corridaId: c.id, grupo: d!.name, sale: sale.toISOString(), motivo: null });
    await audit({ action: "publicaciones.envio_manual", organizationId: ctx.organizationId, actorUserId: ctx.actorUserId, resourceType: "publication_run", resourceId: c.id, requestId: ctx.requestId, metadata: { motivo_anterior: c.state_reason } });
  }
  return out;
}

/** Todos los grupos encendidos en Conexiones › Grupos: candidatos a recibir las vistas previas de aprobación. */
export async function listarGruposDeAprobacion(db: SupabaseClient, organizationId: string) {
  const { data, error } = await db.from("channel_session_groups").select("id, subject, group_chat_id, channel_session_id").eq("organization_id", organizationId).eq("enabled", true).order("subject");
  if (error) falhou(error);
  return data ?? [];
}

/** Grupos encendidos en Conexiones › Grupos que todavía no son destino de publicaciones. */
export async function listarGruposDisponibles(db: SupabaseClient, organizationId: string) {
  const [grupos, destinos] = await Promise.all([
    db.from("channel_session_groups").select("id, subject, group_chat_id, channel_session_id").eq("organization_id", organizationId).eq("enabled", true).order("subject"),
    db.from("publication_destinations").select("group_id").eq("organization_id", organizationId),
  ]);
  if (grupos.error) falhou(grupos.error);
  if (destinos.error) falhou(destinos.error);
  const usados = new Set((destinos.data ?? []).map((d: { group_id: string }) => d.group_id));
  return (grupos.data ?? []).filter((g: { id: string }) => !usados.has(g.id));
}

/**
 * Lo que publicaría hoy una campaña, traído del sitio en este momento: el texto ya armado con su
 * encabezado y pie, y la pieza (imagen o reel) si el formato la pide. Solo lee: no crea corridas
 * ni manda nada. Si el sitio no tiene el contenido, devuelve el motivo en vez de inventarlo.
 */
export async function vistaPreviaDeCampana(db: SupabaseClient, organizationId: string, campanaId: string) {
  const { data: c, error } = await db
    .from("publication_campaigns")
    .select("id, source_id, content_type, format, header_text, footer_text")
    .eq("organization_id", organizationId)
    .eq("id", campanaId)
    .maybeSingle();
  if (error) falhou(error);
  if (!c) throw new PublicacionError("campana_nao_encontrada");
  const [slot, target] = await Promise.all([
    db.from("publication_campaign_slots").select("product_index").eq("organization_id", organizationId).eq("campaign_id", campanaId).order("weekday").order("local_time").limit(1).maybeSingle(),
    db.from("publication_campaign_targets").select("list_ref").eq("organization_id", organizationId).eq("campaign_id", campanaId).order("position").limit(1).maybeSingle(),
  ]);
  try {
    if (!c.source_id) throw new FuenteError("fuente_no_encontrada");
    const fuente = await leerFuente(db, organizationId, c.source_id);
    const r = await resolverCelda(
      { content_type: c.content_type, product_index: slot.data?.product_index ?? null, list_ref: target.data?.list_ref ?? null, format: c.format },
      fuente,
    );
    return {
      disponible: true as const,
      texto: armarTexto(c.format, c.header_text, r.texto, c.footer_text),
      pieza: r.pieza ? { nombre: r.pieza.nombre, mime: r.pieza.mime, bytes: r.pieza.bytes, url: r.pieza.url } : null,
    };
  } catch (e) {
    if (e instanceof FuenteError) return { disponible: false as const, motivo: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------------------------------------
// Hoy, avisos de los lunes e historial
// ---------------------------------------------------------------------------------------------

type EstadoDeMarca = { en_pausa: boolean; resumed_at: string | null };

/**
 * Lo que sale hoy, campaña por campaña y horario por horario, con su estado. `marcas` permite
 * calcularlo con el estado de una marca distinto del guardado (el de antes de un cambio).
 */
export async function planDeHoy(db: SupabaseClient, organizationId: string, now = new Date(), marcas: Record<string, EstadoDeMarca> = {}): Promise<EnvioDelDia[]> {
  const hoy = fechaLocalDe(now, FUSO_PADRAO);
  const [campanas, fuentes, destinos, corridas] = await Promise.all([
    listarCampanas(db, organizationId),
    listarFuentes(db, organizationId, now),
    db.from("publication_destinations").select("id, name, paused, daily_cap, send_until").eq("organization_id", organizationId),
    db.from("publication_runs").select("id, destination_id, campaign_slot_id, scheduled_for, state, state_reason, sent_at").eq("organization_id", organizationId).eq("local_date", fechaLocalComoTexto(hoy)),
  ]);
  if (destinos.error) falhou(destinos.error);
  if (corridas.error) falhou(corridas.error);
  return planDelDia({
    hoy,
    weekday: diaSemanaIso(hoy),
    now,
    timezone: FUSO_PADRAO,
    campanas: campanas as unknown as CampanaDelPlan[],
    destinos: (destinos.data ?? []) as Array<{ id: string; name: string; paused: boolean; daily_cap: number; send_until: string | null }>,
    marcas: fuentes.map((f) => ({ id: f.id, name: f.name, ...(marcas[f.id] ?? { en_pausa: f.en_pausa, resumed_at: f.resumed_at }) })),
    corridas: (corridas.data ?? []) as Array<{ id: string; destination_id: string; campaign_slot_id: string | null; scheduled_for: string; state: string; state_reason: string | null; sent_at: string | null }>,
  });
}

/** Desde qué hora del lunes sale el aviso de la regla: nadie quiere un mensaje a las 00:00. */
const HORA_DEL_AVISO_DE_LUNES = 7;

/**
 * El aviso de la regla de los lunes: la marca se frena sola a las 00:00, y a partir de las 07:00 el
 * grupo de aprobación recibe UN aviso por marca y por lunes (la clave lleva la fecha). Corre en
 * cada pasada del cron; lo que ya se avisó se reconoce por el id del mensaje y no se repite.
 * Devuelve cuántos avisos salieron en esta pasada (cada uno deja su fila de auditoría).
 */
export async function avisarFrenadasDeLunes(db: SupabaseClient, organizationIds: readonly string[], now = new Date()): Promise<number> {
  const hoy = fechaLocalDe(now, FUSO_PADRAO);
  if (diaSemanaIso(hoy) !== 1) return 0;
  const hora = Number(new Intl.DateTimeFormat("en-GB", { timeZone: FUSO_PADRAO, hour: "2-digit", hourCycle: "h23" }).format(now));
  if (hora < HORA_DEL_AVISO_DE_LUNES) return 0;
  let enviados = 0;
  for (const organizationId of organizationIds) {
    const fuentes = (await listarFuentes(db, organizationId, now)).filter((f) => f.en_pausa && !f.paused && f.weekly_pause);
    for (const f of fuentes) {
      const clave = `publicaciones:marca:${f.id}:lunes:${fechaLocalComoTexto(hoy)}`;
      if (await avisoYaEnviado(db, organizationId, clave)) continue;
      const restantes = restantesDeLaMarca(await planDeHoy(db, organizationId, now), f.id, now);
      const r = await enviarAvisoDeMarca(db, organizationId, f.id, textoDelAvisoDeMarca("frenada_por_la_regla_de_los_lunes", f.name, null, restantes), clave);
      if (!r.enviado) continue;
      enviados++;
      await audit({
        action: "publicaciones.marca_frenada_por_la_regla",
        organizationId,
        resourceType: "publication_source",
        resourceId: f.id,
        requestId: clave,
        bypassedRls: true,
        metadata: { accion: "frenada_por_la_regla", aviso_grupos: r.grupos.length },
      });
    }
  }
  return enviados;
}

export type TipoDeEvento = "enviada" | "aprobada" | "rechazada" | "no_salio" | "vista_previa" | "frenada" | "reanudada" | "regla" | "campana" | "grupo" | "configuracion";

export interface EventoDelHistorial {
  cuando: string;
  marcaId: string | null;
  tipo: TipoDeEvento;
  /** Texto ya armado (castellano), sin el «quién». */
  que: string;
  /** Nombre de la persona; null = el sistema. */
  quien: string | null;
}

const hhmmLocal = (iso: string) => new Intl.DateTimeFormat("es-AR", { timeZone: FUSO_PADRAO, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** Por qué no salió, en palabras. Los códigos son los de `ejecucion.ts` y `reglas.ts`. */
export const MOTIVOS_EN_PALABRAS: Record<string, string> = {
  marca_en_pausa: "la marca estaba frenada",
  sin_aprobacion_a_tiempo: "no se pudo pedir la aprobación a tiempo",
  rechazada_por_el_aprobador: "la rechazaron en WhatsApp",
  rechazada_en_pantalla: "la rechazaron en la pantalla",
  tope_diario: "el grupo ya tenía su máximo del día",
  fora_do_horario_do_grupo: "pasó la hora límite del grupo",
  corrida_vencida: "se hizo tarde para enviarla",
  contenido_invalido: "el contenido del sitio no servía",
  envio_manual_fallo: "WhatsApp volvió a fallar al enviarla a mano",
  tres_intentos: "WhatsApp falló en los 3 intentos",
  sin_confirmar: "WhatsApp no contestó: puede haber salido, hay que mirar el grupo",
  vista_previa_no_enviada: "no se pudo mandar la vista previa",
  envio_rechazado: "WhatsApp rechazó el envío",
  error_al_enviar: "falló el envío",
  sin_aprobador: "no hay quién apruebe",
  grupo_de_aprobacion_no_disponible: "el grupo de aprobación no está disponible",
  grupo_sin_conversacion: "el grupo no tiene conversación",
  fuera_de_tiempo: "se hizo tarde para prepararla",
  slot_eliminado: "el horario se borró",
  campana_pausada: "la campaña estaba pausada",
  no_se_preparo: "no se preparó",
};

/**
 * Todo lo que pasó en los últimos días, un renglón por cosa: lo que hizo una persona (del registro
 * de auditoría) y lo que hizo el sistema (de las corridas: vista previa, aprobación, envío, lo que
 * no salió y por qué). Más nuevo primero. Sirve para responder «¿por qué no salió?».
 */
export async function listarHistorial(db: SupabaseClient, organizationId: string, dias: number, now = new Date()): Promise<EventoDelHistorial[]> {
  const desde = new Date(now.getTime() - dias * 86_400_000);
  const [auditoria, corridas, campanas, fuentes, destinos] = await Promise.all([
    db
      .from("api_audit_log")
      .select("action, actor_user_id, resource_id, metadata, created_at")
      .eq("organization_id", organizationId)
      .like("action", "publicaciones.%")
      .gte("created_at", desde.toISOString())
      .order("created_at", { ascending: false })
      .limit(500),
    db
      .from("publication_runs")
      .select("id, destination_id, campaign_slot_id, local_date, scheduled_for, state, state_reason, approved_at, approval_message_id, preview_message_id, sent_at, created_at")
      .eq("organization_id", organizationId)
      .gte("local_date", fechaLocalComoTexto(fechaLocalDe(desde, FUSO_PADRAO)))
      .limit(2000),
    db.from("publication_campaigns").select("id, name, source_id").eq("organization_id", organizationId),
    db.from("publication_sources").select("id, name").eq("organization_id", organizationId),
    db.from("publication_destinations").select("id, name").eq("organization_id", organizationId),
  ]);
  for (const r of [auditoria, corridas, campanas, fuentes, destinos]) if (r.error) falhou(r.error);
  const camp = new Map(((campanas.data ?? []) as Array<{ id: string; name: string; source_id: string | null }>).map((c) => [c.id, c]));
  const marca = new Map(((fuentes.data ?? []) as Array<{ id: string; name: string }>).map((f) => [f.id, f.name]));
  const grupo = new Map(((destinos.data ?? []) as Array<{ id: string; name: string }>).map((d) => [d.id, d.name]));
  const filasAud = (auditoria.data ?? []) as Array<{ action: string; actor_user_id: string | null; resource_id: string | null; metadata: Record<string, unknown> | null; created_at: string }>;
  const nombres = await nomesDosAtendentesCom(db, organizationId, filasAud.map((a) => a.actor_user_id));
  const out: EventoDelHistorial[] = [];

  // Corridas: se agrupan por horario y día (una aprobación vale para todos los grupos).
  const filasCor = (corridas.data ?? []) as Array<{ id: string; destination_id: string; campaign_slot_id: string | null; local_date: string; scheduled_for: string; state: string; state_reason: string | null; approved_at: string | null; approval_message_id: string | null; preview_message_id: string | null; sent_at: string | null; created_at: string }>;
  const slotIds = [...new Set(filasCor.map((r) => r.campaign_slot_id).filter((x): x is string => !!x))];
  const slotACampana = new Map<string, string>();
  if (slotIds.length > 0) {
    const { data, error } = await db.from("publication_campaign_slots").select("id, campaign_id").eq("organization_id", organizationId).in("id", slotIds);
    if (error) falhou(error);
    for (const x of (data ?? []) as Array<{ id: string; campaign_id: string }>) slotACampana.set(x.id, x.campaign_id);
  }
  const previas = [...new Set(filasCor.map((r) => r.preview_message_id).filter((x): x is string => !!x))];
  const cuandoPrevia = new Map<string, string>();
  if (previas.length > 0) {
    const { data, error } = await db.from("messages").select("id, created_at").eq("organization_id", organizationId).in("id", previas);
    if (error) falhou(error);
    for (const m of (data ?? []) as Array<{ id: string; created_at: string }>) cuandoPrevia.set(m.id, m.created_at);
  }
  const lotes = new Map<string, typeof filasCor>();
  for (const r of filasCor) {
    const k = `${r.campaign_slot_id ?? r.id}|${r.local_date}`;
    lotes.set(k, [...(lotes.get(k) ?? []), r]);
  }
  for (const rs of lotes.values()) {
    const c = camp.get(slotACampana.get(rs[0]!.campaign_slot_id ?? "") ?? "");
    const marcaId = c?.source_id ?? null;
    const hora = hhmmLocal([...rs].sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))[0]!.scheduled_for);
    const titulo = c ? `${c.name} (${hora})` : `Publicación de las ${hora} (campaña ya reemplazada o eliminada)`;
    const previa = rs.map((r) => r.preview_message_id && cuandoPrevia.get(r.preview_message_id)).find((x): x is string => !!x);
    if (previa) out.push({ cuando: previa, marcaId, tipo: "vista_previa", que: `${titulo}: vista previa enviada para aprobar`, quien: null });
    const porWhatsApp = rs.find((r) => r.approved_at && r.approval_message_id);
    if (porWhatsApp) out.push({ cuando: porWhatsApp.approved_at!, marcaId, tipo: "aprobada", que: `${titulo}: OK en WhatsApp`, quien: null });
    const enviadas = rs.filter((r) => r.state === "sent" && r.sent_at).sort((a, b) => a.sent_at!.localeCompare(b.sent_at!));
    if (enviadas.length > 0) {
      const desdeH = hhmmLocal(enviadas[0]!.sent_at!);
      const hastaH = hhmmLocal(enviadas[enviadas.length - 1]!.sent_at!);
      out.push({ cuando: enviadas[enviadas.length - 1]!.sent_at!, marcaId, tipo: "enviada", que: `${titulo} enviada a ${enviadas.length} de ${rs.length} ${rs.length === 1 ? "grupo" : "grupos"} (${desdeH === hastaH ? desdeH : `${desdeH} a ${hastaH}`})`, quien: null });
    }
    const caidas = rs.filter((r) => ["expired", "failed", "rejected", "skipped"].includes(r.state));
    const porMotivo = new Map<string, typeof caidas>();
    for (const r of caidas) porMotivo.set(r.state_reason ?? "", [...(porMotivo.get(r.state_reason ?? "") ?? []), r]);
    for (const [motivo, xs] of porMotivo) {
      const tipo: TipoDeEvento = xs[0]!.state === "rejected" ? "rechazada" : "no_salio";
      // La rechazada en pantalla ya tiene su renglón con el nombre de quien la rechazó.
      if (motivo === "rechazada_en_pantalla") continue;
      const dondeGrupos = xs.length === rs.length ? "" : ` en ${xs.map((r) => grupo.get(r.destination_id) ?? "un grupo").join(", ")}`;
      out.push({ cuando: xs[0]!.scheduled_for, marcaId, tipo, que: `${titulo}: no salió${dondeGrupos}, ${MOTIVOS_EN_PALABRAS[motivo] ?? motivo}`, quien: null });
    }
  }

  for (const a of filasAud) {
    const quien = a.actor_user_id ? (nombres.get(a.actor_user_id) ?? "Alguien del equipo") : null;
    const m = a.metadata ?? {};
    const id = a.resource_id ?? "";
    const ev = (tipo: TipoDeEvento, que: string, marcaId: string | null = null) => out.push({ cuando: a.created_at, marcaId, tipo, que, quien });
    switch (a.action) {
      case "publicaciones.fuente_pausa":
        if (m.accion === "pausar") ev("frenada", `${marca.get(id) ?? "Marca"} frenada`, id);
        else if (m.accion === "retomar") ev("reanudada", `${marca.get(id) ?? "Marca"} reanudada`, id);
        else ev("regla", `${marca.get(id) ?? "Marca"}: regla de los lunes ${m.weekly_pause ? "encendida" : "apagada"}`, id);
        break;
      case "publicaciones.marca_frenada_por_la_regla":
        ev("frenada", `${marca.get(id) ?? "Marca"} frenada por la regla de los lunes (aviso enviado)`, id);
        break;
      case "publicaciones.campana_guardada": {
        const c = camp.get(id);
        const nombre = c?.name ?? "Una campaña que ya no existe";
        if (m.unida === true && Array.isArray(m.antes)) {
          const antes = (m.antes as unknown[]).filter((x): x is string => typeof x === "string");
          ev("campana", antes.length === 1 ? `${nombre}: antes se llamaba «${antes[0]}»` : `${nombre}: une ${antes.map((x) => `«${x}»`).join(", ")}`, c?.source_id ?? null);
        }
        else if (m.creada === true) ev("campana", `${nombre} creada`, c?.source_id ?? null);
        else if (Object.keys(m).length === 1 && "paused" in m) ev("campana", `${nombre} ${m.paused ? "pausada" : "reanudada"}`, c?.source_id ?? null);
        else ev("campana", `${nombre} modificada`, c?.source_id ?? null);
        break;
      }
      case "publicaciones.campana_eliminada":
        if (typeof m.unida_en === "string" && typeof m.name === "string") ev("campana", `«${m.name}» unida en «${m.unida_en}»`, typeof m.source_id === "string" ? m.source_id : null);
        else ev("campana", `${typeof m.name === "string" ? m.name : "Una campaña"} eliminada`);
        break;
      case "publicaciones.destino_creado":
        ev("grupo", `${grupo.get(id) ?? "Un grupo"} agregado a Publicaciones`);
        break;
      case "publicaciones.destino_quitado":
        ev("grupo", `${typeof m.name === "string" ? m.name : "Un grupo"} quitado de Publicaciones`);
        break;
      case "publicaciones.destino_updated": {
        const campos = Array.isArray(m.campos) ? (m.campos as string[]) : [];
        const nombre = grupo.get(id) ?? "Un grupo";
        if (campos.length === 1 && campos[0] === "paused") ev("grupo", `${nombre} ${m.paused ? "pausado" : "reanudado"}`);
        else {
          const que = campos.map((x) => (x === "daily_cap" ? "máximo por día" : x === "send_until" ? "hora límite" : x === "name" ? "nombre" : x === "paused" ? (m.paused ? "pausado" : "reanudado") : x));
          ev("grupo", `${nombre}: cambió ${que.join(", ")}`);
        }
        break;
      }
      case "publicaciones.corrida_resuelta": {
        const r = filasCor.find((x) => x.id === id);
        const c = r ? camp.get(slotACampana.get(r.campaign_slot_id ?? "") ?? "") : undefined;
        const titulo = c ? `${c.name} (${hhmmLocal(r!.scheduled_for)})` : "Publicación";
        ev(m.decision === "aprobar" ? "aprobada" : "rechazada", `${titulo}: ${m.decision === "aprobar" ? "aprobada" : "rechazada"} en la pantalla${r ? ` para ${grupo.get(r.destination_id) ?? "un grupo"}` : ""}`, c?.source_id ?? null);
        break;
      }
      case "publicaciones.envio_manual": {
        const r = filasCor.find((x) => x.id === id);
        const c = r ? camp.get(slotACampana.get(r.campaign_slot_id ?? "") ?? "") : undefined;
        ev("aprobada", `${c ? `${c.name} (${hhmmLocal(r!.scheduled_for)})` : "Publicación"}: «Enviar ahora»${r ? ` a ${grupo.get(r.destination_id) ?? "un grupo"}` : ""}`, c?.source_id ?? null);
        break;
      }
      case "publicaciones.fuente_creada":
        ev("configuracion", `Marca ${typeof m.name === "string" ? m.name : ""} conectada`.trim());
        break;
      case "publicaciones.aprobador_agregado":
      case "publicaciones.aprobador_quitado":
        ev("configuracion", a.action.endsWith("agregado") ? "Aprobador agregado" : "Aprobador quitado");
        break;
      default:
        break;
    }
  }
  return out.sort((x, y) => y.cuando.localeCompare(x.cuando));
}
