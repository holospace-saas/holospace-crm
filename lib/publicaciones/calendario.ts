/**
 * O CALENDÁRIO DA GRADE: que corridas existem num dia, e a que horas.
 *
 * Puro: sem banco, sem relógio global. A hora do slot é HORA LOCAL do destino, e o dia da
 * semana é o ISO (1 = segunda … 7 = domingo) do dia LOCAL, não o do servidor.
 */
import { instantFromWall, wallClock } from "@/lib/agent-engine/pacing/relogio-de-parede";

export interface SlotDaGrade {
  id: string;
  weekday: number;
  /** `HH:MM` ou `HH:MM:SS`, como o Postgres devolve o `time`. */
  local_time: string;
  enabled: boolean;
  /** Minutos que se corre la hora de este grupo respecto de la campaña (envío escalonado). */
  offset_minutes?: number;
}

export interface FechaLocal {
  y: number;
  mo: number;
  d: number;
}

export interface CorridaDoDia {
  slotId: string;
  /** `YYYY-MM-DD` no fuso do destino: junto com o slot, a chave de idempotência. */
  localDate: string;
  scheduledFor: Date;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function fechaLocalComoTexto(f: FechaLocal): string {
  return `${f.y}-${pad(f.mo)}-${pad(f.d)}`;
}

/** A data de calendário que o instante tem no fuso dado. */
export function fechaLocalDe(instante: Date, timezone: string): FechaLocal {
  const w = wallClock(instante, timezone);
  return { y: w.y, mo: w.mo, d: w.d };
}

/** Dia da semana ISO de uma data de calendário (1 = segunda … 7 = domingo). */
export function diaSemanaIso(f: FechaLocal): number {
  const js = new Date(Date.UTC(f.y, f.mo - 1, f.d)).getUTCDay(); // 0 = domingo
  return js === 0 ? 7 : js;
}

/** `HH:MM[:SS]` → minutos desde a meia-noite, ou `null` se o texto não for uma hora. */
export function minutosDoDia(horaLocal: string): number | null {
  const m = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(horaLocal);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return h * 60 + mi;
}

/**
 * O instante em que a hora local do slot acontece naquela data. O fuso do negócio (Argentina)
 * não tem horário de verão; a conversão usa a hora cheia e soma os minutos.
 */
export function instanteDoSlot(f: FechaLocal, horaLocal: string, timezone: string): Date | null {
  const minutos = minutosDoDia(horaLocal);
  if (minutos === null) return null;
  const base = instantFromWall(f.y, f.mo, f.d, Math.floor(minutos / 60), timezone);
  return new Date(base.getTime() + (minutos % 60) * 60_000);
}

/** As corridas que a grade pede para uma data local, em ordem de horário. Slot desligado não entra. */
export function corridasDoDia(slots: readonly SlotDaGrade[], f: FechaLocal, timezone: string): CorridaDoDia[] {
  const dia = diaSemanaIso(f);
  const out: CorridaDoDia[] = [];
  for (const s of slots) {
    if (!s.enabled || s.weekday !== dia) continue;
    const instante = instanteDoSlot(f, s.local_time, timezone);
    if (!instante) continue;
    out.push({ slotId: s.id, localDate: fechaLocalComoTexto(f), scheduledFor: new Date(instante.getTime() + (s.offset_minutes ?? 0) * 60_000) });
  }
  return out.sort((a, b) => a.scheduledFor.getTime() - b.scheduledFor.getTime());
}

/** A partir de quando o preparo de uma corrida deve rodar. */
export function inicioDoPreparo(scheduledFor: Date, minutosAntes: number): Date {
  return new Date(scheduledFor.getTime() - minutosAntes * 60_000);
}

/** Minutos desde a meia-noite LOCAL do instante (0..1439). */
export function minutosLocales(instante: Date, timezone: string): number {
  const w = wallClock(instante, timezone);
  return w.h * 60 + w.mi;
}

/** O começo (segunda 00:00 local) da semana do instante. */
export function inicioDeLaSemana(instante: Date, timezone: string): Date {
  const f = fechaLocalDe(instante, timezone);
  const dia = diaSemanaIso(f);
  const lunes = new Date(Date.UTC(f.y, f.mo - 1, f.d - (dia - 1)));
  return instantFromWall(lunes.getUTCFullYear(), lunes.getUTCMonth() + 1, lunes.getUTCDate(), 0, timezone);
}
