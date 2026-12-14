/**
 * EL RESUMEN DE LAS 21:00: un mensaje por día al grupo de aprobación con qué salió y qué no. Usa el
 * mismo cálculo que la pantalla Resultados, así los dos dicen siempre lo mismo.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";

import { fechaLocalComoTexto, fechaLocalDe, minutosLocales } from "./calendario";
import { crearEfectos } from "./efectos";
import { conversacionDeAprobacion, type DestinoActivo, type SlotDeDestino } from "./ejecucion";
import { clasificarMensaje, siguienteIntento, type FilaDeMensaje } from "./intentos";
import { crearRepo } from "./repo-supabase";
import { resultadosDelDia, type EnvioDelResultado, type Resultados } from "./resultados";
import { MOTIVOS_EN_PALABRAS } from "./servicio";

const ZONA = "America/Argentina/Buenos_Aires";
/** Sale desde las 21:00. Si algo del día sigue abierto se lo espera hasta las 22:00; después de las 23:00 ya no sale. */
const DESDE_MIN = 21 * 60;
const ESPERA_HASTA_MIN = 22 * 60;
const HASTA_MIN = 23 * 60;

export function horaDelResumen(minutos: number, abiertos: number): boolean {
  if (minutos < DESDE_MIN || minutos >= HASTA_MIN) return false;
  return abiertos === 0 || minutos >= ESPERA_HASTA_MIN;
}

const hora = (iso: string) => new Intl.DateTimeFormat("es-AR", { timeZone: ZONA, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** Los envíos se cuentan por grupo: una campaña con 9 grupos son 9 envíos. */
export function textoDelResumen(r: Resultados): string | null {
  const t = r.totales;
  if (t.esperados === 0) return null;
  const [, mes, dia] = r.fecha.split("-");
  const titulo = `📋 Resumen de hoy, ${dia}/${mes}`;
  if (t.salio === t.esperados) return `${titulo}\n\n✅ ${t.salio === 1 ? "Salió el único envío del día." : `Salieron todos: ${t.salio} de ${t.esperados} envíos.`}`;
  const renglon = (e: EnvioDelResultado, estado: "no_salio" | "sin_confirmar") => {
    const gs = e.grupos.filter((g) => g.estado === estado);
    const total = e.grupos.length || e.total;
    const n = e.grupos.length === 0 ? e.total : gs.length;
    const motivo = MOTIVOS_EN_PALABRAS[(gs[0]?.motivo ?? e.motivo) ?? ""] ?? "no se pudo preparar";
    return `• ${hora(e.salida)} ${e.campana ?? "Campaña eliminada"}${total > 1 ? ` (${n} de ${total} grupos)` : ""}: ${motivo}`;
  };
  const bloque = (estado: "no_salio" | "sin_confirmar", encabezado: string) => {
    const es = r.envios.filter((e) => (e.grupos.length === 0 ? e.estado === estado : e.grupos.some((g) => g.estado === estado)));
    return es.length === 0 ? [] : ["", encabezado, ...es.map((e) => renglon(e, estado))];
  };
  const abiertos = t.pendiente + t.reintentando;
  return [
    titulo,
    "",
    `⚠️ Salieron ${t.salio} de ${t.esperados} envíos.`,
    ...bloque("no_salio", "No salieron:"),
    ...bloque("sin_confirmar", "Sin confirmar, hay que mirar el grupo:"),
    ...(abiertos > 0 ? ["", `Todavía sin terminar: ${abiertos}.`] : []),
    "",
    "El detalle está en Publicaciones › Resultados.",
  ].join("\n");
}

/** Corre en cada pasada del cron. Devuelve cuántos resúmenes salieron. */
export async function enviarResumenes(db: SupabaseClient, organizationIds: readonly string[], now = new Date()): Promise<number> {
  const minutos = minutosLocales(now, ZONA);
  if (minutos < DESDE_MIN || minutos >= HASTA_MIN) return 0;
  const fecha = fechaLocalComoTexto(fechaLocalDe(now, ZONA));
  let enviados = 0;
  for (const org of organizationIds) {
    const { data, error } = await db.from("messages").select("id, status, external_id, error_code, error_message, created_at, metadata").eq("organization_id", org).eq("metadata->>source", "publicaciones_resumen").eq("metadata->>fecha", fecha).order("created_at");
    if (error) throw new Error(`publicaciones:resumen:${error.message}`);
    const filas = (data ?? []) as Array<FilaDeMensaje & { id: string; created_at: string; metadata: { chat?: string } }>;
    const chats = new Map<string, { d: DestinoActivo; slot: SlotDeDestino }>();
    for (const d of await crearRepo(db).destinos(org)) for (const slot of d.slots) {
      const chat = conversacionDeAprobacion(d, slot);
      if (chat && !chats.has(chat)) chats.set(chat, { d, slot });
    }
    const faltan = [...chats].flatMap(([chat, x]) => {
      const sig = siguienteIntento(filas.filter((f) => f.metadata.chat === chat).map((f) => ({ messageId: f.id, cuando: new Date(f.created_at), resultado: clasificarMensaje(f), detalle: null })), now);
      return sig.tipo === "enviar" ? [{ chat, ...x, numero: sig.numero }] : [];
    });
    if (faltan.length === 0) continue;
    const r = await resultadosDelDia(db, org, fecha, now);
    const texto = textoDelResumen(r);
    if (!texto || !horaDelResumen(minutos, r.totales.pendiente + r.totales.reintentando)) continue;
    for (const f of faltan) if (await crearEfectos(db).resumir(f.d, f.slot, { fecha, chat: f.chat }, texto, f.numero)) enviados++;
    logger.info("publicaciones.resumen_del_dia", { organization_id: org, fecha, esperados: r.totales.esperados, salieron: r.totales.salio });
  }
  return enviados;
}
