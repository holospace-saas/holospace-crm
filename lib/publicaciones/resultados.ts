/**
 * RESULTADOS: ¿salieron todos o faltó alguno? Un día, envío por envío y grupo por grupo, con cada
 * intento (doc de producto 13). Se arma de lo que el motor registró y, para hoy, también de la
 * grilla: un horario que el motor no llegó a procesar aparece como faltante, no desaparece.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { fechaLocalComoTexto, fechaLocalDe } from "./calendario";
import { lerConteudo } from "./contenido";
import { clasificarMensaje, type FilaDeMensaje, type ResultadoDeIntento } from "./intentos";
import { esReenviable, planDeHoy } from "./servicio";

const ZONA = "America/Argentina/Buenos_Aires";

export type EstadoDeResultado = "salio" | "no_salio" | "sin_confirmar" | "reintentando" | "pendiente" | "en_pausa";
export interface GrupoDelResultado {
  corridaId: string;
  /** Se puede mandar ahora: es de hoy, no salió y hay algo preparado para mandar. */
  reenviable: boolean;
  grupo: string;
  estado: EstadoDeResultado;
  motivo: string | null;
  cuando: string | null;
  aprobada: string | null;
  intentos: Array<{ cuando: string; resultado: ResultadoDeIntento; detalle: string | null }>;
}
export interface EnvioDelResultado {
  clave: string;
  salida: string;
  campana: string | null;
  marcaId: string | null;
  /** Cuántos envíos representa (los que todavía no se crearon no tienen el detalle por grupo). */
  total: number;
  estado: EstadoDeResultado;
  motivo: string | null;
  grupos: GrupoDelResultado[];
}
export interface Resultados {
  fecha: string;
  totales: Record<EstadoDeResultado, number> & { esperados: number };
  envios: EnvioDelResultado[];
}

export function estadoDeCorrida(state: string, motivo: string | null): EstadoDeResultado {
  if (state === "sent") return "salio";
  if (motivo === "sin_confirmar") return "sin_confirmar";
  if (motivo === "marca_en_pausa") return "en_pausa";
  if (["failed", "expired", "skipped", "rejected"].includes(state)) return "no_salio";
  return motivo === "reintentando" || motivo === "comprobando" ? "reintentando" : "pendiente";
}

/** Lo que más importa manda: un grupo sin recibir pesa más que ocho que sí. */
const PESO: readonly EstadoDeResultado[] = ["no_salio", "sin_confirmar", "reintentando", "pendiente", "salio", "en_pausa"];
export const peorEstado = (xs: readonly EstadoDeResultado[]): EstadoDeResultado => PESO.find((e) => xs.includes(e)) ?? "pendiente";

export function totalesDe(envios: readonly EnvioDelResultado[]): Resultados["totales"] {
  const t = { salio: 0, no_salio: 0, sin_confirmar: 0, reintentando: 0, pendiente: 0, en_pausa: 0, esperados: 0 };
  for (const e of envios) {
    if (e.grupos.length === 0) t[e.estado] += e.total;
    for (const g of e.grupos) t[g.estado]++;
  }
  // Lo que estaba en pausa no se esperaba: no cuenta como falla.
  t.esperados = t.salio + t.no_salio + t.sin_confirmar + t.reintentando + t.pendiente;
  return t;
}

export async function resultadosDelDia(db: SupabaseClient, organizationId: string, fecha: string, now = new Date()): Promise<Resultados> {
  const leer = <T,>(r: { data: unknown; error: { message: string } | null }): T[] => {
    if (r.error) throw new Error(`publicaciones:resultados:${r.error.message}`);
    return (r.data ?? []) as T[];
  };
  const [rc, rd, rca, rs] = await Promise.all([
    db.from("publication_runs").select("id, destination_id, campaign_slot_id, scheduled_for, state, state_reason, approved_at, sent_at, preview_message_id, content").eq("organization_id", organizationId).eq("local_date", fecha).order("scheduled_for"),
    db.from("publication_destinations").select("id, name").eq("organization_id", organizationId),
    db.from("publication_campaigns").select("id, name, source_id").eq("organization_id", organizationId),
    db.from("publication_campaign_slots").select("id, campaign_id").eq("organization_id", organizationId),
  ]);
  const corridas = leer<{ id: string; destination_id: string; campaign_slot_id: string | null; scheduled_for: string; state: string; state_reason: string | null; approved_at: string | null; sent_at: string | null; preview_message_id: string | null; content: unknown }>(rc);
  const grupos = new Map(leer<{ id: string; name: string }>(rd).map((d) => [d.id, d.name]));
  const campanas = new Map(leer<{ id: string; name: string; source_id: string | null }>(rca).map((c) => [c.id, c]));
  const slots = new Map(leer<{ id: string; campaign_id: string }>(rs).map((s) => [s.id, s]));

  const ids = corridas.map((c) => c.id);
  const previas = [...new Set(corridas.map((c) => c.preview_message_id).filter((x): x is string => !!x))];
  const [rm, rp] = await Promise.all([
    ids.length === 0 ? { data: [], error: null } : db.from("messages").select("status, external_id, error_code, error_message, created_at, metadata").eq("organization_id", organizationId).eq("metadata->>source", "publicaciones").in("metadata->>publication_run_id", ids).order("created_at"),
    previas.length === 0 ? { data: [], error: null } : db.from("messages").select("id, body").eq("organization_id", organizationId).in("id", previas),
  ]);
  const mensajes = leer<FilaDeMensaje & { created_at: string; metadata: { publication_run_id?: string } }>(rm);
  // La campaña pudo borrarse o unirse a otra: el nombre que tenía está en la vista previa que se aprobó.
  const nombreEnLaPrevia = new Map(leer<{ id: string; body: string | null }>(rp).map((m) => [m.id, /^PUBLICACIÓN PARA APROBAR: "([^"\n]+)"/.exec(m.body ?? "")?.[1] ?? null]));

  const esHoy = fecha === fechaLocalComoTexto(fechaLocalDe(now, ZONA));
  const lotes = new Map<string, typeof corridas>();
  for (const c of corridas) {
    const k = c.campaign_slot_id ?? c.preview_message_id ?? c.id;
    lotes.set(k, [...(lotes.get(k) ?? []), c]);
  }
  const envios: EnvioDelResultado[] = [...lotes].map(([clave, cs]) => {
    const campana = campanas.get(slots.get(cs[0]!.campaign_slot_id ?? "")?.campaign_id ?? "");
    const filas: GrupoDelResultado[] = cs.map((c) => ({
      corridaId: c.id,
      reenviable: esHoy && esReenviable(c.state, c.state_reason) && lerConteudo(c.content) !== null,
      grupo: grupos.get(c.destination_id) ?? "-",
      estado: estadoDeCorrida(c.state, c.state_reason),
      motivo: c.state_reason,
      cuando: c.sent_at,
      aprobada: c.approved_at,
      intentos: mensajes.filter((m) => m.metadata.publication_run_id === c.id).map((m) => ({ cuando: m.created_at, resultado: clasificarMensaje(m), detalle: m.error_message ?? m.error_code })),
    }));
    const estado = peorEstado(filas.map((f) => f.estado));
    return {
      clave,
      salida: cs[0]!.scheduled_for,
      campana: campana?.name ?? cs.map((c) => nombreEnLaPrevia.get(c.preview_message_id ?? "")).find((x) => !!x) ?? null,
      marcaId: campana?.source_id ?? null,
      total: filas.length,
      estado,
      motivo: filas.find((f) => f.estado === estado)?.motivo ?? null,
      grupos: filas,
    };
  });

  if (esHoy) {
    const [plan, ra] = await Promise.all([
      planDeHoy(db, organizationId, now),
      db.from("api_audit_log").select("resource_id, created_at").eq("organization_id", organizationId).eq("action", "publicaciones.campana_guardada").gte("created_at", `${fecha}T03:00:00Z`),
    ]);
    const cambios = leer<{ resource_id: string | null; created_at: string }>(ra);
    for (const p of plan) {
      if (p.corridas.length > 0) continue;
      // Guardada después de su propia hora: el horario pudo no existir todavía. Se muestra, pero no cuenta como falla.
      const despues = cambios.some((c) => c.resource_id === p.campanaId && Date.parse(c.created_at) > Date.parse(p.salida));
      const falta = p.estado === "no_salio" && p.motivo === "no_se_preparo";
      const estado: EstadoDeResultado = falta && !despues ? "no_salio" : p.estado === "programada" ? "pendiente" : "en_pausa";
      const motivo = falta && despues ? "campana_modificada_despues" : (p.motivo ?? ({ frenada: "marca_en_pausa", pausada: "campana_pausada", sin_grupos: "grupos_en_pausa" } as Record<string, string>)[p.estado] ?? null);
      envios.push({ clave: p.slotId, salida: p.salida, campana: p.campana, marcaId: p.marcaId, total: p.grupos || p.gruposPausados, estado, motivo, grupos: [] });
    }
  }
  envios.sort((a, b) => a.salida.localeCompare(b.salida));
  return { fecha, totales: totalesDe(envios), envios };
}
