/**
 * LOS INTENTOS DE ENVÍO (doc de producto 13): tres en total, separados, y se corta. Puro y sin base.
 *
 * Cada intento es un mensaje propio en `messages`, con el id de la corrida en `metadata`: de ahí
 * salen la cuenta, las horas y los errores. No hay un contador aparte que pueda desincronizarse.
 *
 * Regla de seguridad: solo se repite lo que WhatsApp rechazó de forma explícita. Sin respuesta
 * (demora, reinicio) el mensaje pudo haber salido: no se repite, queda «sin confirmar».
 */
export const INTENTOS_MAX = 3;
/** Minutos desde el PRIMER intento en que puede salir cada uno. */
export const MINUTOS_POR_INTENTO = [0, 3, 10] as const;
/** Cuánto se espera la copia que devuelve WhatsApp antes de dar un envío por «sin confirmar». */
const ESPERA_DE_LA_COPIA_MIN = 3;
/** El cron corre una vez por minuto, unos segundos antes o después. */
const HOLGURA_MS = 30_000;

export type ResultadoDeIntento = "salio" | "fallo" | "incierto";
export interface Intento {
  messageId: string;
  cuando: Date;
  resultado: ResultadoDeIntento;
  detalle: string | null;
}

export interface FilaDeMensaje {
  status: string;
  external_id: string | null;
  error_code: string | null;
  error_message: string | null;
}

/** Códigos con los que el mensaje seguro NO llegó a WhatsApp. Un error `<canal>_<código HTTP>` es un rechazo explícito. */
const NUNCA_SALIO = new Set(["pre_go_live", "channel_disabled", "storage_sign_failed", "publicacion_sin_conexion"]);

export function clasificarMensaje(m: FilaDeMensaje): ResultadoDeIntento {
  if (m.external_id || ["sent", "delivered", "read"].includes(m.status)) return "salio";
  if (m.status !== "failed") return "incierto";
  if (NUNCA_SALIO.has(m.error_code ?? "") || /^[a-z]+_\d{3}\b/.test(m.error_message ?? "")) return "fallo";
  return "incierto";
}

export type Siguiente =
  | { tipo: "enviar"; numero: number }
  /** `comprobando`: WhatsApp no contestó y se espera su copia; si no, se espera la hora del próximo intento. */
  | { tipo: "esperar"; comprobando: boolean }
  | { tipo: "salio"; intento: Intento }
  | { tipo: "cortar"; motivo: "tres_intentos" | "sin_confirmar" };

/** Qué corresponde ahora, mirando los intentos anteriores (en orden). */
export function siguienteIntento(previos: readonly Intento[], now: Date): Siguiente {
  const salio = previos.find((i) => i.resultado === "salio");
  if (salio) return { tipo: "salio", intento: salio };
  if (previos.length === 0) return { tipo: "enviar", numero: 1 };
  const incierto = previos.find((i) => i.resultado === "incierto");
  if (incierto) return now.getTime() - incierto.cuando.getTime() >= ESPERA_DE_LA_COPIA_MIN * 60_000 - HOLGURA_MS ? { tipo: "cortar", motivo: "sin_confirmar" } : { tipo: "esperar", comprobando: true };
  if (previos.length >= INTENTOS_MAX) return { tipo: "cortar", motivo: "tres_intentos" };
  const desde = previos[0]!.cuando.getTime() + MINUTOS_POR_INTENTO[previos.length]! * 60_000 - HOLGURA_MS;
  return now.getTime() >= desde ? { tipo: "enviar", numero: previos.length + 1 } : { tipo: "esperar", comprobando: false };
}

/** La clave del mensaje de cada intento: el primero conserva la de siempre. */
export const claveDeIntento = (base: string, numero: number) => (numero === 1 ? base : `${base}:${numero}`);

/**
 * «Enviar ahora»: una persona pide mandar lo que no salió. La corrida vuelve a «aprobada» con la
 * hora nueva en el motivo (la programada no se pisa: Resultados la sigue mostrando) y sale con UN
 * intento. Devuelve la hora nueva, o `null` si la corrida no es un pedido manual.
 */
export const motivoManual = (cuando: Date) => `manual:${cuando.toISOString()}`;
export function horaManual(motivo: string | null | undefined): Date | null {
  if (!motivo?.startsWith("manual:")) return null;
  const d = new Date(motivo.slice("manual:".length));
  return Number.isNaN(d.getTime()) ? null : d;
}
