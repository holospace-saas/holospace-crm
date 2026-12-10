/**
 * Contratos de entrada da API de publicações. Um só lugar: a rota valida aqui e o serviço
 * confia no que sai daqui.
 */
import { z } from "zod";

import { FORMATOS, TIPOS_DE_CONTEUDO } from "./contenido";

const nome = z.string().trim().min(1).max(120);

export const fuenteNuevaSchema = z
  .object({
    name: nome,
    base_url: z
      .string()
      .trim()
      .url()
      .refine((u) => u.startsWith("https://"), "A URL do site precisa ser https.")
      .transform((u) => u.replace(/\/+$/, "")),
    api_key: z.string().min(16).max(500),
  })
  .strict();

export const destinoNuevoSchema = z
  .object({
    group_id: z.string().uuid(),
    source_id: z.string().uuid().nullable().default(null),
    name: nome,
    daily_cap: z.number().int().min(1).max(20).default(5),
    timezone: z.string().min(3).max(64).default("America/Argentina/Buenos_Aires"),
  })
  .strict()
  .superRefine((d, ctx) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: d.timezone });
    } catch {
      ctx.addIssue({ code: "custom", path: ["timezone"], message: "Zona horaria desconocida." });
    }
  });

export const destinoCambioSchema = z
  .object({
    name: nome.optional(),
    daily_cap: z.number().int().min(1).max(20).optional(),
    paused: z.boolean().optional(),
    source_id: z.string().uuid().nullable().optional(),
  })
  .strict()
  .refine((c) => Object.keys(c).length > 0, "No hay nada para cambiar.");

const horaLocal = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora HH:MM.");

export const slotSchema = z
  .object({
    weekday: z.number().int().min(1).max(7),
    local_time: horaLocal,
    content_type: z.enum(TIPOS_DE_CONTEUDO),
    product_index: z.number().int().min(1).max(6).nullable().default(null),
    list_ref: z.string().trim().min(1).max(200).nullable().default(null),
    format: z.enum(FORMATOS).default("text"),
    approval_mode: z.enum(["manual", "auto"]).default("manual"),
    enabled: z.boolean().default(true),
  })
  .strict()
  .superRefine((s, ctx) => {
    if ((s.content_type === "product_n") !== (s.product_index !== null)) {
      ctx.addIssue({ code: "custom", path: ["product_index"], message: "Producto N exige el número y los otros tipos no lo llevan." });
    }
    if (s.content_type === "price_list_general") {
      if (s.format !== "text") ctx.addIssue({ code: "custom", path: ["format"], message: "La lista de precios solo sale como texto." });
      if (!s.list_ref) ctx.addIssue({ code: "custom", path: ["list_ref"], message: "Indicá qué lista usa esta celda." });
    }
  });

/** La grade completa de un destino: reemplaza la anterior. Un horario no se repite en el mismo día. */
export const gradeSchema = z
  .object({ slots: z.array(slotSchema).max(200) })
  .strict()
  .superRefine((g, ctx) => {
    const vistos = new Set<string>();
    for (const [i, s] of g.slots.entries()) {
      const clave = `${s.weekday}|${s.local_time}`;
      if (vistos.has(clave)) {
        ctx.addIssue({ code: "custom", path: ["slots", i], message: "Hay dos publicaciones el mismo día y a la misma hora." });
      }
      vistos.add(clave);
    }
  });

export const funcionSchema = z.object({ enabled: z.boolean() }).strict();

export type FuenteNueva = z.infer<typeof fuenteNuevaSchema>;
export type DestinoNuevo = z.infer<typeof destinoNuevoSchema>;
export type DestinoCambio = z.infer<typeof destinoCambioSchema>;
export type SlotEntrada = z.infer<typeof slotSchema>;
