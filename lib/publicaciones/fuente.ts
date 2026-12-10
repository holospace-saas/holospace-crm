/**
 * LA FUENTE DE CONTENIDO: el cliente HTTP del sitio (contrato versión 1 de la API de
 * publicaciones de `site-poke`, ver `docs/FEATURES.md` de ese repo) y la elección de qué
 * pedirle según la celda de la grade.
 *
 * Seguridad: la URL del sitio pasa por la misma guarda que cualquier URL externa (nada de
 * direcciones privadas ni redirecciones), la clave se descifra en el momento y no se loguea,
 * y la respuesta tiene tope de tamaño.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { byteaToBuffer, decryptKey } from "@/lib/crypto/aes_gcm";
import { assertUrlDeMidiaSegura } from "@/lib/messaging/media/url-de-midia-externa";


const TIMEOUT_MS = 15_000;
const LIMITE_JSON_BYTES = 2 * 1024 * 1024;

export const manifiestoSchema = z.object({
  version: z.literal(1),
  generado_en: z.string(),
  listas: z.array(z.object({ ref: z.string().min(1), nombre: z.string(), tipo: z.string() })),
  semana: z.object({
    estado: z.enum(["lista", "generando", "error", "sin_piezas"]),
    productos: z.array(
      z.object({ indice: z.number().int().min(1).max(6), nombre: z.string(), frase: z.string(), precio: z.number() }),
    ),
    archivos: z.array(
      z.object({
        nombre: z.string(),
        tipo: z.enum(["flyer", "reel"]),
        formato: z.enum(["post", "historia"]).nullable(),
        indice: z.number().int().min(1).max(6).nullable(),
        url: z.string().url(),
        bytes: z.number().int().nonnegative(),
      }),
    ),
  }),
});
export type Manifiesto = z.infer<typeof manifiestoSchema>;

const listaSchema = z.object({
  version: z.literal(1),
  ref: z.string(),
  nombre: z.string(),
  texto: z.string(),
});
export type ListaDelSitio = z.infer<typeof listaSchema>;

export interface FuenteConectada {
  baseUrl: string;
  apiKey: string;
}

export class FuenteError extends Error {
  constructor(
    readonly code: "fuente_no_encontrada" | "fuente_apagada" | "sitio_no_responde" | "respuesta_invalida" | "contenido_no_disponible",
    detalle?: string,
  ) {
    super(detalle ? `${code}: ${detalle}` : code);
    this.name = "FuenteError";
  }
}

export type Fetcher = (
  url: string,
  init: { headers: Record<string, string>; signal: AbortSignal; redirect: "error" },
) => Promise<Response>;

/** Lee la fuente de la organización y descifra la clave. Siempre con `organization_id` en el filtro. */
export async function leerFuente(db: SupabaseClient, organizationId: string, sourceId: string): Promise<FuenteConectada> {
  const { data, error } = await db
    .from("publication_sources")
    .select("base_url, api_key_encrypted, api_key_iv, api_key_tag, enabled")
    .eq("organization_id", organizationId)
    .eq("id", sourceId)
    .maybeSingle();
  if (error || !data) throw new FuenteError("fuente_no_encontrada");
  if (!data.enabled) throw new FuenteError("fuente_apagada");
  const apiKey = decryptKey({
    ciphertext: byteaToBuffer(data.api_key_encrypted),
    iv: byteaToBuffer(data.api_key_iv),
    tag: byteaToBuffer(data.api_key_tag),
  });
  return { baseUrl: String(data.base_url).replace(/\/+$/, ""), apiKey };
}

async function pedirJson(f: FuenteConectada, ruta: string, fetcher: Fetcher): Promise<unknown> {
  const url = `${f.baseUrl}/wp-json/wc-whatsapp-builder/v1/publicaciones/${ruta}`;
  try {
    await assertUrlDeMidiaSegura(url);
  } catch {
    throw new FuenteError("sitio_no_responde", "dirección no permitida");
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetcher(url, {
      headers: { "X-Publicaciones-Key": f.apiKey, Accept: "application/json" },
      signal: ac.signal,
      redirect: "error",
    });
    if (!res.ok) throw new FuenteError("sitio_no_responde", `HTTP ${res.status}`);
    const texto = await res.text();
    if (texto.length > LIMITE_JSON_BYTES) throw new FuenteError("respuesta_invalida", "respuesta demasiado grande");
    return JSON.parse(texto) as unknown;
  } catch (e) {
    if (e instanceof FuenteError) throw e;
    throw new FuenteError("sitio_no_responde");
  } finally {
    clearTimeout(timer);
  }
}

export async function pedirManifiesto(f: FuenteConectada, fetcher: Fetcher = fetch as Fetcher): Promise<Manifiesto> {
  const r = manifiestoSchema.safeParse(await pedirJson(f, "manifiesto", fetcher));
  if (!r.success) throw new FuenteError("respuesta_invalida", "manifiesto");
  return r.data;
}

export async function pedirLista(f: FuenteConectada, ref: string, fetcher: Fetcher = fetch as Fetcher): Promise<ListaDelSitio> {
  if (!/^\d+$/.test(ref)) throw new FuenteError("contenido_no_disponible", "referencia de lista inválida");
  const r = listaSchema.safeParse(await pedirJson(f, `lista/${ref}`, fetcher));
  if (!r.success) throw new FuenteError("respuesta_invalida", "lista");
  return r.data;
}

// ─── Qué pedir según la celda de la grade ───

const peso = (n: number) => `$${new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 }).format(n)}`;

export function textoDeProducto(p: Manifiesto["semana"]["productos"][number]): string {
  return [`*${p.nombre}*`, p.frase.trim(), peso(p.precio)].filter((l) => l.length > 0).join("\n");
}

export function textoDeLosElegidos(productos: Manifiesto["semana"]["productos"]): string {
  const orden = [...productos].sort((a, b) => a.indice - b.indice);
  return ["*Esta semana*", "", ...orden.map((p) => textoDeProducto(p)).flatMap((t) => [t, ""])].join("\n").trim();
}

export interface PiezaElegida {
  url: string;
  nombre: string;
  bytes: number;
  mime: string;
}

/** La pieza de la semana que corresponde a la celda: flyer en formato post, o reel; `indice` null = todas. */
export function elegirPieza(semana: Manifiesto["semana"], tipo: "flyer" | "reel", indice: number | null): PiezaElegida | null {
  const a = semana.archivos.find((x) => x.tipo === tipo && x.indice === indice && (tipo === "reel" || x.formato === "post"));
  if (!a) return null;
  return { url: a.url, nombre: a.nombre, bytes: a.bytes, mime: tipo === "flyer" ? "image/png" : "video/mp4" };
}

export interface ResolucionDeCelda {
  texto: string;
  pieza: PiezaElegida | null;
  origen: { lista: string | null; produto: number | null };
}

/**
 * Convierte una celda de la grade en lo que hay que publicar, o lanza `contenido_no_disponible`
 * con el motivo. Nunca inventa contenido: si falta la lista o la pieza, no se publica.
 */
export async function resolverCelda(
  slot: { content_type: "price_list_general" | "picks_list" | "product_n"; product_index: number | null; list_ref: string | null; format: "text" | "image" | "reel" },
  f: FuenteConectada,
  fetcher: Fetcher = fetch as Fetcher,
): Promise<ResolucionDeCelda> {
  if (slot.content_type === "price_list_general") {
    if (slot.format !== "text") throw new FuenteError("contenido_no_disponible", "la lista de precios solo sale como texto");
    if (!slot.list_ref) throw new FuenteError("contenido_no_disponible", "la celda no indica qué lista usar");
    const lista = await pedirLista(f, slot.list_ref, fetcher);
    if (lista.texto.trim().length === 0) throw new FuenteError("contenido_no_disponible", "la lista está vacía");
    return { texto: lista.texto.trim(), pieza: null, origen: { lista: lista.nombre, produto: null } };
  }

  const manifiesto = await pedirManifiesto(f, fetcher);
  const semana = manifiesto.semana;
  if (semana.estado !== "lista") {
    throw new FuenteError("contenido_no_disponible", `las piezas de la semana están en estado ${semana.estado}`);
  }
  const indice = slot.content_type === "product_n" ? slot.product_index : null;
  const producto = indice === null ? null : (semana.productos.find((p) => p.indice === indice) ?? null);
  if (indice !== null && !producto) {
    throw new FuenteError("contenido_no_disponible", `no hay producto ${indice} en la selección de la semana`);
  }
  if (indice === null && semana.productos.length === 0) {
    throw new FuenteError("contenido_no_disponible", "la selección de la semana está vacía");
  }

  const texto = producto ? textoDeProducto(producto) : textoDeLosElegidos(semana.productos);
  const origen = { lista: null, produto: indice };
  if (slot.format === "text") return { texto, pieza: null, origen };
  const pieza = elegirPieza(semana, slot.format === "image" ? "flyer" : "reel", indice);
  if (!pieza) throw new FuenteError("contenido_no_disponible", "la pieza no está generada");
  return { texto, pieza, origen };
}
