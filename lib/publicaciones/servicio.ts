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

import { armarTexto } from "./contenido";
import { FuenteError, leerFuente, resolverCelda } from "./fuente";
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
  return conPausa(data as FilaDeFuente, now);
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
  const { data, error } = await db.from("publication_destinations").delete().eq("organization_id", ctx.organizationId).eq("id", destinoId).select("id");
  if (error) falhou(error);
  if (!data || data.length === 0) throw new PublicacionError("destino_nao_encontrado");
  await audit({
    action: "publicaciones.destino_quitado",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_destination",
    resourceId: destinoId,
    requestId: ctx.requestId,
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
  const { data, error } = await db.from("publication_campaigns").delete().eq("organization_id", ctx.organizationId).eq("id", campanaId).select("id");
  if (error) falhou(error);
  if (!data || data.length === 0) throw new PublicacionError("campana_nao_encontrada");
  await audit({
    action: "publicaciones.campana_eliminada",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_campaign",
    resourceId: campanaId,
    requestId: ctx.requestId,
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
