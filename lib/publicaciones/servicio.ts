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
import { createAdminClient } from "@/lib/supabase/admin";

import type { DestinoCambio, DestinoNuevo, FuenteNueva, SlotEntrada } from "./schemas";

export type CodigoDeErro =
  | "grupo_nao_encontrado"
  | "grupo_desligado"
  | "fonte_nao_encontrada"
  | "destino_nao_encontrado"
  | "destino_ja_existe"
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

/** A chave nunca volta: a lista de fontes mostra só nome e endereço. */
export async function listarFuentes(db: SupabaseClient, organizationId: string) {
  const { data, error } = await db
    .from("publication_sources")
    .select("id, name, base_url, enabled, created_at")
    .eq("organization_id", organizationId)
    .order("created_at");
  if (error) falhou(error);
  return data ?? [];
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
  const ids = filas.map((d) => d.id);
  const grupos = filas.map((d) => d.group_id);
  const [slots, gruposRes] = await Promise.all([
    db.from("publication_slots").select("*").eq("organization_id", organizationId).in("destination_id", ids),
    db.from("channel_session_groups").select("id, subject, group_chat_id, enabled").eq("organization_id", organizationId).in("id", grupos),
  ]);
  if (slots.error) falhou(slots.error);
  if (gruposRes.error) falhou(gruposRes.error);
  const porDestino = new Map<string, unknown[]>();
  for (const sl of (slots.data ?? []) as Array<{ destination_id: string }>) {
    porDestino.set(sl.destination_id, [...(porDestino.get(sl.destination_id) ?? []), sl]);
  }
  const porGrupo = new Map((gruposRes.data ?? []).map((g: { id: string }) => [g.id, g]));
  return filas.map((d) => ({ ...d, group: porGrupo.get(d.group_id) ?? null, slots: porDestino.get(d.id) ?? [] }));
}

export async function crearDestino(db: SupabaseClient, ctx: Contexto, entrada: DestinoNuevo) {
  const { data: grupo, error: erroGrupo } = await db
    .from("channel_session_groups")
    .select("id, channel_session_id, enabled")
    .eq("organization_id", ctx.organizationId)
    .eq("id", entrada.group_id)
    .maybeSingle();
  if (erroGrupo) falhou(erroGrupo);
  if (!grupo) throw new PublicacionError("grupo_nao_encontrado");
  // Só se publica num grupo que a organização já ligou em Conexões › Grupos.
  if (!grupo.enabled) throw new PublicacionError("grupo_desligado");

  if (entrada.source_id) await conferirFuente(db, ctx.organizationId, entrada.source_id);

  const { data, error } = await db
    .from("publication_destinations")
    .insert({
      organization_id: ctx.organizationId,
      channel_session_id: grupo.channel_session_id,
      group_id: grupo.id,
      source_id: entrada.source_id,
      name: entrada.name,
      daily_cap: entrada.daily_cap,
      timezone: entrada.timezone,
    })
    .select("id, name, daily_cap, timezone, paused, source_id, group_id")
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
  if (cambio.source_id) await conferirFuente(db, ctx.organizationId, cambio.source_id);
  const { data, error } = await db
    .from("publication_destinations")
    .update(cambio)
    .eq("organization_id", ctx.organizationId)
    .eq("id", destinoId)
    .select("id, name, daily_cap, timezone, paused, source_id")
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

/**
 * Reemplaza la grade de un destino. Sin transacción en el cliente: primero se graban (upsert)
 * los horarios nuevos y después se borran los que sobran, así un fallo a mitad deja la grade
 * vieja completa o con de más, nunca vacía.
 */
export async function reemplazarGrade(db: SupabaseClient, ctx: Contexto, destinoId: string, slots: readonly SlotEntrada[]) {
  const { data: destino, error: erroDestino } = await db
    .from("publication_destinations")
    .select("id")
    .eq("organization_id", ctx.organizationId)
    .eq("id", destinoId)
    .maybeSingle();
  if (erroDestino) falhou(erroDestino);
  if (!destino) throw new PublicacionError("destino_nao_encontrado");

  if (slots.length > 0) {
    const filas = slots.map((s) => ({ ...s, organization_id: ctx.organizationId, destination_id: destinoId }));
    const { error } = await db.from("publication_slots").upsert(filas, { onConflict: "destination_id,weekday,local_time" });
    if (error) falhou(error);
  }

  const { data: existentes, error: erroLeitura } = await db
    .from("publication_slots")
    .select("id, weekday, local_time")
    .eq("organization_id", ctx.organizationId)
    .eq("destination_id", destinoId);
  if (erroLeitura) falhou(erroLeitura);
  // El Postgres devuelve `time` como HH:MM:SS; la entrada llega como HH:MM.
  const claves = new Set(slots.map((s) => `${s.weekday}|${s.local_time}`));
  const sobran = (existentes ?? []).filter((e) => !claves.has(`${e.weekday}|${String(e.local_time).slice(0, 5)}`)).map((e) => e.id);
  if (sobran.length > 0) {
    const { error } = await db
      .from("publication_slots")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .eq("destination_id", destinoId)
      .in("id", sobran);
    if (error) falhou(error);
  }
  await audit({
    action: "publicaciones.grade_updated",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_destination",
    resourceId: destinoId,
    requestId: ctx.requestId,
    metadata: { slots: slots.length, removidos: sobran.length },
  });
  return { slots: slots.length, removidos: sobran.length };
}

/** Enciende o apaga la función de la organización (`settings.publicaciones.enabled`). Apagada por defecto. */
export async function definirFuncion(ctx: Contexto, enabled: boolean) {
  // `organizations` solo la escribe el cliente admin: con el de sesión, la RLS casa cero filas y el PostgREST responde éxito.
  const admin = createAdminClient();
  const { data, error } = await admin.from("organizations").select("settings").eq("id", ctx.organizationId).maybeSingle();
  if (error || !data) falhou(error);
  // `settings` es un jsonb compartido: leer, mezclar y grabar conserva lo que no es nuestro.
  const settings = (data.settings ?? {}) as Record<string, unknown>;
  const actual = (settings.publicaciones ?? {}) as Record<string, unknown>;
  const nuevo = { ...settings, publicaciones: { ...actual, enabled } };
  const { error: errorGrabar } = await admin.from("organizations").update({ settings: nuevo }).eq("id", ctx.organizationId);
  if (errorGrabar) falhou(errorGrabar);
  await audit({
    action: "publicaciones.funcion_updated",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "organization",
    resourceId: ctx.organizationId,
    requestId: ctx.requestId,
    metadata: { enabled },
  });
  return { enabled };
}

/** Lee el interruptor. Cualquier valor que no sea el booleano `true` es "apagada". */
export function funcionActiva(settings: unknown): boolean {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  const p = (settings as Record<string, unknown>).publicaciones;
  if (!p || typeof p !== "object" || Array.isArray(p)) return false;
  return (p as Record<string, unknown>).enabled === true;
}


export async function listarAprobadores(db: SupabaseClient, organizationId: string, destinoId: string) {
  const { data, error } = await db
    .from("publication_approvers")
    .select("id, contact_id, created_at, contacts(name, display_name)")
    .eq("organization_id", organizationId)
    .eq("destination_id", destinoId)
    .order("created_at");
  if (error) falhou(error);
  return data ?? [];
}

export async function agregarAprobador(db: SupabaseClient, ctx: Contexto, destinoId: string, contactId: string) {
  const { data: destino, error: e1 } = await db.from("publication_destinations").select("id").eq("organization_id", ctx.organizationId).eq("id", destinoId).maybeSingle();
  if (e1) falhou(e1);
  if (!destino) throw new PublicacionError("destino_nao_encontrado");
  const { data: contacto, error: e2 } = await db.from("contacts").select("id").eq("organization_id", ctx.organizationId).eq("id", contactId).maybeSingle();
  if (e2) falhou(e2);
  if (!contacto) throw new PublicacionError("contacto_nao_encontrado");
  const { data, error } = await db
    .from("publication_approvers")
    .insert({ organization_id: ctx.organizationId, destination_id: destinoId, contact_id: contactId })
    .select("id, contact_id, destination_id")
    .single();
  if (error || !data) falhou(error, "aprobador_ja_existe");
  await audit({
    action: "publicaciones.aprobador_agregado",
    organizationId: ctx.organizationId,
    actorUserId: ctx.actorUserId,
    resourceType: "publication_approver",
    resourceId: data.id,
    requestId: ctx.requestId,
    metadata: { destination_id: destinoId, contact_id: contactId },
  });
  return data;
}

export async function quitarAprobador(db: SupabaseClient, ctx: Contexto, destinoId: string, contactId: string) {
  const { data, error } = await db
    .from("publication_approvers")
    .delete()
    .eq("organization_id", ctx.organizationId)
    .eq("destination_id", destinoId)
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
    metadata: { destination_id: destinoId, contact_id: contactId },
  });
}

/** Corridas recientes de la organización (hoy y últimos días), con el destino. Sin el contenido completo. */
export async function listarCorridas(db: SupabaseClient, organizationId: string, desdeFecha: string) {
  const { data, error } = await db
    .from("publication_runs")
    .select("id, destination_id, slot_id, local_date, scheduled_for, state, state_reason, approved_at, sent_at")
    .eq("organization_id", organizationId)
    .gte("local_date", desdeFecha)
    .order("scheduled_for", { ascending: false })
    .limit(200);
  if (error) falhou(error);
  return data ?? [];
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
