/**
 * EL PLAN: lo que una campaña hace en la semana y lo que sale hoy, calculado de las campañas, los
 * grupos, las marcas y las corridas ya creadas.
 *
 * Puro (sin banco ni reloj global) y sin imports de servidor: lo usan la pantalla (controles al
 * guardar una campaña, vista Semana) y el servidor (pantalla Hoy, avisos de marca). Una sola
 * regla para las dos puntas: lo que la pantalla promete es lo que el motor hace.
 */
import { instanteDoSlot, minutosDoDia, type FechaLocal } from "./calendario";

/** Los mismos números que usa el motor (`ejecucion.ts`): no se copian a mano en la pantalla. */
export const MINUTOS_DE_PREPARO = 45;
export const TOLERANCIA_MIN = 30;

export interface Horario {
  id?: string;
  weekday: number;
  local_time: string;
  product_index: number | null;
}

export interface CampanaDelPlan {
  id: string;
  name: string;
  source_id: string | null;
  paused: boolean;
  stagger_minutes: number;
  slots: Horario[];
  /** En el orden de envío (`position`). */
  targets: Array<{ destination_id: string }>;
}

export interface DestinoDelPlan {
  id: string;
  name: string;
  paused: boolean;
  daily_cap: number;
  send_until: string | null;
}

export interface MarcaDelPlan {
  id: string;
  name: string;
  en_pausa: boolean;
  resumed_at: string | null;
}

export interface CorridaDelPlan {
  id: string;
  destination_id: string;
  campaign_slot_id: string | null;
  scheduled_for: string;
  state: string;
  state_reason: string | null;
  sent_at: string | null;
}

const hhmm = (v: string) => String(v).slice(0, 5);
const aHora = (min: number) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

// ---------------------------------------------------------------------------------------------
// La semana de una campaña
// ---------------------------------------------------------------------------------------------

/** Una fila de la grilla horas × días: a esta hora, en qué días sale (y qué producto, si aplica). */
export interface FilaDeGrilla {
  hora: string;
  /** weekday ISO (1 = lunes … 7 = domingo) → producto (null cuando el contenido no lo usa). */
  dias: Map<number, number | null>;
}

/** Los horarios de una campaña como grilla: una fila por hora, ordenadas. */
export function grillaDeHorarios(slots: readonly Horario[]): FilaDeGrilla[] {
  const porHora = new Map<string, Map<number, number | null>>();
  for (const s of slots) {
    const h = hhmm(s.local_time);
    if (!porHora.has(h)) porHora.set(h, new Map());
    porHora.get(h)!.set(s.weekday, s.product_index ?? null);
  }
  return [...porHora.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([hora, dias]) => ({ hora, dias }));
}

/** La grilla de vuelta a horarios, como los guarda la API. */
export function horariosDeGrilla(filas: readonly FilaDeGrilla[], conProducto: boolean): Horario[] {
  const out: Horario[] = [];
  for (const f of filas) {
    for (const [weekday, producto] of [...f.dias.entries()].sort(([a], [b]) => a - b)) {
      out.push({ weekday, local_time: f.hora, product_index: conProducto ? (producto ?? 1) : null });
    }
  }
  return out;
}

/**
 * El horario en una línea, agrupado por hora: «Lun, Mié, Vie, Dom 11:00 · Mar, Jue, Sáb 19:30».
 * Con producto, un tramo por día: «Mar 17:00 (1) · Jue 17:00 (2)».
 */
export function resumenDeHorario(slots: readonly Horario[], nombreDelDia: (n: number) => string, conProducto: boolean): string {
  if (conProducto) {
    return [...slots]
      .sort((a, b) => a.weekday - b.weekday || hhmm(a.local_time).localeCompare(hhmm(b.local_time)))
      .map((s) => `${nombreDelDia(s.weekday)} ${hhmm(s.local_time)} (${s.product_index ?? 1})`)
      .join(" · ");
  }
  return grillaDeHorarios(slots)
    .map((f) => `${[...f.dias.keys()].sort((a, b) => a - b).map(nombreDelDia).join(", ")} ${f.hora}`)
    .join(" · ");
}

// ---------------------------------------------------------------------------------------------
// Controles al guardar una campaña
// ---------------------------------------------------------------------------------------------

export type Control =
  | { tipo: "ultimo_grupo"; hora: string }
  | { tipo: "despues_del_limite"; grupo: string; hora: string; limite: string; dia: number }
  | { tipo: "supera_el_maximo"; grupos: Array<{ grupo: string; dias: number[]; envios: number; maximo: number }> }
  | { tipo: "grupos_pausados"; grupos: string[] }
  | { tipo: "horario_ocupado"; choques: Array<{ dia: number; hora: string; campana: string }> };

/**
 * Lo que la persona tiene que saber antes de guardar, calculado como lo haría el motor:
 * - a qué hora le llega al último grupo (el envío es escalonado);
 * - si a algún grupo le tocaría después de su «nada después de las» (ese día no le llega);
 * - si algún día un grupo recibiría más envíos que su máximo, sumando TODAS las campañas
 *   (pasado el máximo, lo que sobra no sale);
 * - si hay grupos pausados (no reciben hasta reanudarlos).
 * No bloquea: avisa. Un control repetido para varios días se informa una vez, con el primer día.
 */
export function controlesDeCampana(
  campana: { id: string | null; slots: readonly Horario[]; stagger_minutes: number; targets: ReadonlyArray<{ destination_id: string }> },
  destinos: readonly DestinoDelPlan[],
  otras: ReadonlyArray<Pick<CampanaDelPlan, "id" | "name" | "paused" | "slots" | "targets">>,
): Control[] {
  const out: Control[] = [];
  const porId = new Map(destinos.map((d) => [d.id, d]));
  const orden = campana.targets.map((t) => porId.get(t.destination_id)).filter((d): d is DestinoDelPlan => !!d);
  if (campana.slots.length === 0 || orden.length === 0) return out;

  // Mismo choque que rechaza el servidor al guardar (horario_ocupado): otra campaña, pausada o no,
  // que comparte algún grupo y sale el mismo día a la misma hora. Dicho antes, con nombre.
  const mios = new Set(campana.targets.map((t) => t.destination_id));
  const choques: Array<{ dia: number; hora: string; campana: string }> = [];
  for (const o of otras) {
    if (o.id === campana.id || !o.targets.some((t) => mios.has(t.destination_id))) continue;
    const suyos = new Set(o.slots.map((s) => `${s.weekday}|${hhmm(s.local_time)}`));
    for (const s of campana.slots) if (suyos.has(`${s.weekday}|${hhmm(s.local_time)}`)) choques.push({ dia: s.weekday, hora: hhmm(s.local_time), campana: o.name });
  }
  if (choques.length > 0) out.push({ tipo: "horario_ocupado", choques: choques.sort((a, b) => a.dia - b.dia || a.hora.localeCompare(b.hora)) });

  const ultimaHora = Math.max(...campana.slots.map((s) => minutosDoDia(hhmm(s.local_time)) ?? 0));
  out.push({ tipo: "ultimo_grupo", hora: aHora(ultimaHora + (orden.length - 1) * campana.stagger_minutes) });

  const yaDicho = new Set<string>();
  for (const s of [...campana.slots].sort((a, b) => a.weekday - b.weekday)) {
    const base = minutosDoDia(hhmm(s.local_time)) ?? 0;
    orden.forEach((d, i) => {
      if (!d.send_until) return;
      const limite = minutosDoDia(hhmm(d.send_until));
      const llega = base + i * campana.stagger_minutes;
      const k = `limite|${d.id}|${hhmm(s.local_time)}`;
      if (limite !== null && llega >= limite && !yaDicho.has(k)) {
        yaDicho.add(k);
        out.push({ tipo: "despues_del_limite", grupo: d.name, hora: aHora(llega), limite: hhmm(d.send_until), dia: s.weekday });
      }
    });
  }

  // Envíos por grupo y día, sumando las otras campañas activas que alcanzan al mismo grupo.
  const activas = otras.filter((o) => o.id !== campana.id && !o.paused);
  // Un solo renglón con todos los grupos que se pasan, y en qué días.
  const excedidos: Array<{ grupo: string; dias: number[]; envios: number; maximo: number }> = [];
  for (const d of orden) {
    const dias: number[] = [];
    let peor = 0;
    for (let dia = 1; dia <= 7; dia++) {
      let n = campana.slots.filter((s) => s.weekday === dia).length;
      for (const o of activas) if (o.targets.some((t) => t.destination_id === d.id)) n += o.slots.filter((s) => s.weekday === dia).length;
      if (n > d.daily_cap) {
        dias.push(dia);
        peor = Math.max(peor, n);
      }
    }
    if (dias.length > 0) excedidos.push({ grupo: d.name, dias, envios: peor, maximo: d.daily_cap });
  }
  if (excedidos.length > 0) out.push({ tipo: "supera_el_maximo", grupos: excedidos });

  // Un solo renglón para todos los pausados: el estado de cada uno ya se ve en «Dónde».
  const pausados = orden.filter((d) => d.paused).map((d) => d.name);
  if (pausados.length > 0) out.push({ tipo: "grupos_pausados", grupos: pausados });
  return out;
}

// ---------------------------------------------------------------------------------------------
// Hoy
// ---------------------------------------------------------------------------------------------

export type EstadoDelEnvio =
  | "programada"
  | "frenada"
  | "pausada"
  | "preparando"
  | "espera_ok"
  | "aprobada"
  | "enviando"
  | "enviada"
  | "rechazada"
  | "no_salio"
  | "sin_grupos";

export interface EnvioDelDia {
  slotId: string;
  campanaId: string;
  campana: string;
  marcaId: string | null;
  marca: string | null;
  /** Hora de la campaña (la del primer grupo), `HH:MM`. */
  hora: string;
  /** ISO: cuándo sale al primer grupo. */
  salida: string;
  /** Grupos que lo reciben hoy (activos y antes de su hora límite). */
  grupos: number;
  /** Grupos de la campaña que hoy no lo reciben porque están pausados. */
  gruposPausados: number;
  estado: EstadoDelEnvio;
  /** Por qué no salió (código), cuando `estado` es `no_salio` o `rechazada`. */
  motivo: string | null;
  /** Corridas creadas para este horario hoy (una por grupo). */
  corridas: CorridaDelPlan[];
  /** Corridas esperando aprobación: la pantalla aprueba o rechaza estas. */
  pendientes: string[];
  enviadas: number;
  /** Primer y último envío real (ISO), cuando hubo. */
  primerEnvio: string | null;
  ultimoEnvio: string | null;
}

const TERMINALES = new Set(["sent", "failed", "expired", "rejected", "skipped"]);

/**
 * Todo lo que la grilla pide para hoy, con el estado que tiene ahora. Una fila por campaña y horario
 * (no por grupo): la aprobación vale para todos los grupos del mismo horario. Ordenado por hora.
 */
export function planDelDia(e: {
  hoy: FechaLocal;
  weekday: number;
  now: Date;
  timezone: string;
  campanas: readonly CampanaDelPlan[];
  destinos: readonly DestinoDelPlan[];
  marcas: readonly MarcaDelPlan[];
  corridas: readonly CorridaDelPlan[];
}): EnvioDelDia[] {
  const porDestino = new Map(e.destinos.map((d) => [d.id, d]));
  const porMarca = new Map(e.marcas.map((m) => [m.id, m]));
  const out: EnvioDelDia[] = [];
  const ahora = e.now.getTime();

  for (const c of e.campanas) {
    const marca = c.source_id ? (porMarca.get(c.source_id) ?? null) : null;
    for (const s of c.slots) {
      if (s.weekday !== e.weekday || !s.id) continue;
      const salida = instanteDoSlot(e.hoy, hhmm(s.local_time), e.timezone);
      if (!salida) continue;
      const base = minutosDoDia(hhmm(s.local_time)) ?? 0;
      let grupos = 0;
      let gruposPausados = 0;
      c.targets.forEach((t, i) => {
        const d = porDestino.get(t.destination_id);
        if (!d) return;
        if (d.paused) {
          gruposPausados++;
          return;
        }
        const limite = d.send_until ? minutosDoDia(hhmm(d.send_until)) : null;
        if (limite !== null && base + i * c.stagger_minutes >= limite) return;
        grupos++;
      });
      const corridas = e.corridas.filter((r) => r.campaign_slot_id === s.id);
      const enviadas = corridas.filter((r) => r.state === "sent");
      const tiempos = enviadas.map((r) => r.sent_at).filter((x): x is string => !!x).sort();
      const fila: EnvioDelDia = {
        slotId: s.id,
        campanaId: c.id,
        campana: c.name,
        marcaId: marca?.id ?? null,
        marca: marca?.name ?? null,
        hora: hhmm(s.local_time),
        salida: salida.toISOString(),
        grupos,
        gruposPausados,
        estado: "programada",
        motivo: null,
        corridas,
        pendientes: corridas.filter((r) => r.state === "awaiting_approval").map((r) => r.id),
        enviadas: enviadas.length,
        primerEnvio: tiempos[0] ?? null,
        ultimoEnvio: tiempos[tiempos.length - 1] ?? null,
      };
      Object.assign(fila, estadoDelEnvio(c, marca, corridas, salida.getTime(), ahora, grupos));
      out.push(fila);
    }
  }
  // Corridas de hoy cuyo horario ya no existe (campaña eliminada o reemplazada): salieron o no de
  // verdad, y esconderlas mentiría sobre el día. Van como filas propias, sin campaña, por minuto.
  const conocidos = new Set(e.campanas.flatMap((c) => c.slots.map((s) => s.id).filter((x): x is string => !!x)));
  const huerfanas = new Map<string, CorridaDelPlan[]>();
  for (const r of e.corridas) {
    if (r.campaign_slot_id && conocidos.has(r.campaign_slot_id)) continue;
    const k = `${r.campaign_slot_id ?? "sin"}|${r.scheduled_for.slice(0, 16)}`;
    huerfanas.set(k, [...(huerfanas.get(k) ?? []), r]);
  }
  for (const [k, corridas] of huerfanas) {
    const primera = [...corridas].sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for))[0]!;
    const enviadas = corridas.filter((r) => r.state === "sent");
    const tiempos = enviadas.map((r) => r.sent_at).filter((x): x is string => !!x).sort();
    const salida = Date.parse(primera.scheduled_for);
    const minutos = minutosDoDia(new Intl.DateTimeFormat("en-GB", { timeZone: e.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(salida))) ?? 0;
    const fila: EnvioDelDia = {
      slotId: `sin-campana:${k}`,
      campanaId: "",
      campana: "",
      marcaId: null,
      marca: null,
      hora: aHora(minutos),
      salida: new Date(salida).toISOString(),
      grupos: corridas.length,
      gruposPausados: 0,
      estado: "programada",
      motivo: null,
      corridas,
      pendientes: corridas.filter((r) => r.state === "awaiting_approval").map((r) => r.id),
      enviadas: enviadas.length,
      primerEnvio: tiempos[0] ?? null,
      ultimoEnvio: tiempos[tiempos.length - 1] ?? null,
    };
    Object.assign(fila, estadoDelEnvio({ id: "", name: "", source_id: null, paused: false, stagger_minutes: 0, slots: [], targets: [] }, null, corridas, salida, e.now.getTime(), corridas.length));
    out.push(fila);
  }
  return out.sort((a, b) => a.salida.localeCompare(b.salida) || a.campana.localeCompare(b.campana));
}

function estadoDelEnvio(
  c: CampanaDelPlan,
  marca: MarcaDelPlan | null,
  corridas: readonly CorridaDelPlan[],
  salida: number,
  ahora: number,
  grupos: number,
): { estado: EstadoDelEnvio; motivo: string | null } {
  if (corridas.length > 0) {
    const hay = (st: string) => corridas.some((r) => r.state === st);
    if (hay("awaiting_approval")) return { estado: "espera_ok", motivo: null };
    if (hay("preparing")) return { estado: "preparando", motivo: null };
    if (hay("sending")) return { estado: "enviando", motivo: null };
    if (hay("approved")) return { estado: "aprobada", motivo: null };
    if (corridas.every((r) => TERMINALES.has(r.state))) {
      if (hay("sent")) return { estado: "enviada", motivo: null };
      const rechazo = corridas.find((r) => r.state === "rejected");
      if (rechazo) return { estado: "rechazada", motivo: rechazo.state_reason };
      return { estado: "no_salio", motivo: corridas.find((r) => r.state_reason)?.state_reason ?? null };
    }
  }
  const paso = ahora > salida + TOLERANCIA_MIN * 60_000;
  const frenadaAlSalir = marca?.resumed_at ? Date.parse(marca.resumed_at) >= salida : false;
  if (marca?.en_pausa) return paso || ahora > salida ? { estado: "no_salio", motivo: "marca_en_pausa" } : { estado: "frenada", motivo: null };
  if (frenadaAlSalir) return { estado: "no_salio", motivo: "marca_en_pausa" };
  if (c.paused) return paso ? { estado: "no_salio", motivo: "campana_pausada" } : { estado: "pausada", motivo: null };
  if (grupos === 0) return { estado: "sin_grupos", motivo: null };
  if (paso) return { estado: "no_salio", motivo: "no_se_preparo" };
  return { estado: "programada", motivo: null };
}

/** Cuándo llega la vista previa de un envío (ISO). */
export function llegadaDeLaVistaPrevia(salidaIso: string): string {
  return new Date(Date.parse(salidaIso) - MINUTOS_DE_PREPARO * 60_000).toISOString();
}

/** Hasta cuándo se puede aprobar (ISO): pasado esto vence sin salir. */
export function vencimientoDeLaAprobacion(salidaIso: string): string {
  return new Date(Date.parse(salidaIso) + TOLERANCIA_MIN * 60_000).toISOString();
}

// ---------------------------------------------------------------------------------------------
// Avisos de marca por WhatsApp
// ---------------------------------------------------------------------------------------------

export type CambioDeMarca = "reanudada" | "frenada" | "frenada_por_la_regla_de_los_lunes";

/**
 * El texto que llega a «Holospace Publicaciones» cuando una marca cambia de estado: qué pasó,
 * quién, y qué significa hoy (lo que todavía sale, o lo que deja de salir). Sin emojis.
 */
export function textoDelAvisoDeMarca(
  cambio: CambioDeMarca,
  marca: string,
  quien: string | null,
  restantes: ReadonlyArray<{ hora: string; campana: string; grupos: number }>,
): string {
  const lista = (xs: typeof restantes) => xs.map((x) => `${x.hora} ${x.campana}`).join(", ");
  const grupos = Math.max(0, ...restantes.map((x) => x.grupos));
  const aGrupos = grupos === 1 ? "a 1 grupo" : `a ${grupos} grupos`;
  if (cambio === "reanudada") {
    const cabeza = `${marca} reanudada${quien ? ` por ${quien}` : ""}.`;
    if (restantes.length === 0) return `${cabeza} Hoy no le queda nada por salir.`;
    return `${cabeza} Hoy ${restantes.length === 1 ? "sale" : "salen"} ${lista(restantes)}, ${aGrupos}. Cada envío pide el OK acá 45 minutos antes.`;
  }
  if (cambio === "frenada") {
    const cabeza = `${marca} frenada${quien ? ` por ${quien}` : ""}. No sale nada de ${marca} a ningún grupo hasta reanudarla en Publicaciones › Marcas.`;
    if (restantes.length === 0) return cabeza;
    return `${cabeza} Hoy ${restantes.length === 1 ? "deja" : "dejan"} de salir ${lista(restantes)}.`;
  }
  const cabeza = `${marca} quedó frenada desde hoy 00:00 por la regla de los lunes. Reanudala en Publicaciones › Marcas cuando las listas de esta semana estén cargadas.`;
  if (restantes.length === 0) return cabeza;
  return `${cabeza} Si la reanudás a tiempo, hoy ${restantes.length === 1 ? "sale" : "salen"} ${lista(restantes)}.`;
}

/** Lo que de una marca todavía puede salir hoy (para el aviso y la confirmación de reanudar). */
export function restantesDeLaMarca(plan: readonly EnvioDelDia[], marcaId: string, now: Date): Array<{ hora: string; campana: string; grupos: number }> {
  return plan
    .filter((p) => p.marcaId === marcaId && Date.parse(p.salida) > now.getTime() && p.grupos > 0 && !["enviada", "rechazada", "no_salio", "pausada"].includes(p.estado))
    .map((p) => ({ hora: p.hora, campana: p.campana, grupos: p.grupos }));
}
