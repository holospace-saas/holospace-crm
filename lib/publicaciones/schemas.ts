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
    /** Hora local después de la cual el grupo no recibe nada; `null` saca el límite. */
    send_until: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora HH:MM.")
      .nullable()
      .optional(),
  })
  .strict()
  .refine((c) => Object.keys(c).length > 0, "No hay nada para cambiar.");

/**
 * La pausa de una marca: `pausar` la frena ya; `retomar` la destraba (lo que tenía que salir
 * mientras estuvo en pausa no sale tarde); `weekly_pause` la frena sola cada lunes 00:00.
 */
export const fuentePausaSchema = z
  .object({
    accion: z.enum(["pausar", "retomar"]).optional(),
    weekly_pause: z.boolean().optional(),
  })
  .strict()
  .refine((c) => Object.keys(c).length > 0, "No hay nada para cambiar.");

const horaLocal = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora HH:MM.");
const mensaje = z
  .string()
  .max(500)
  .nullable()
  .default(null)
  .transform((v) => (v === null || v.trim() === "" ? null : v.trim()));

const horarioSchema = z
  .object({
    weekday: z.number().int().min(1).max(7),
    local_time: horaLocal,
    product_index: z.number().int().min(1).max(6).nullable().default(null),
  })
  .strict();

const destinoDeCampanaSchema = z
  .object({
    destination_id: z.string().uuid(),
    list_ref: z.string().trim().min(1).max(200).nullable().default(null),
  })
  .strict();

/**
 * Una CAMPAÑA: qué se publica, cuándo y en qué grupos. Reemplaza la definición completa
 * (horarios y grupos incluidos) en cada guardado.
 */
export const campanaSchema = z
  .object({
    name: nome,
    source_id: z.string().uuid().nullable().default(null),
    content_type: z.enum(TIPOS_DE_CONTEUDO),
    format: z.enum(FORMATOS).default("text"),
    header_text: mensaje,
    footer_text: mensaje,
    approval_mode: z.enum(["manual", "auto"]).default("manual"),
    /** Grupo de WhatsApp donde sale la vista previa; el primero que responde SÍ o NO decide. Sin grupo, el chat del aprobador. */
    approval_group_id: z.string().uuid().nullable().default(null),
    stagger_minutes: z.number().int().min(0).max(60).default(5),
    paused: z.boolean().default(false),
    slots: z.array(horarioSchema).min(1).max(100),
    targets: z.array(destinoDeCampanaSchema).min(1).max(30),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.content_type === "price_list_general" && c.format !== "text") {
      ctx.addIssue({ code: "custom", path: ["format"], message: "La lista de precios solo sale como texto." });
    }
    for (const [i, h] of c.slots.entries()) {
      if ((c.content_type === "product_n") !== (h.product_index !== null)) {
        ctx.addIssue({ code: "custom", path: ["slots", i, "product_index"], message: "Producto N exige el número en cada horario y los otros contenidos no lo llevan." });
      }
    }
    const horas = new Set<string>();
    for (const [i, h] of c.slots.entries()) {
      const k = `${h.weekday}|${h.local_time}`;
      if (horas.has(k)) ctx.addIssue({ code: "custom", path: ["slots", i], message: "Hay dos horarios el mismo día y a la misma hora." });
      horas.add(k);
    }
    const grupos = new Set<string>();
    for (const [i, t] of c.targets.entries()) {
      if (grupos.has(t.destination_id)) ctx.addIssue({ code: "custom", path: ["targets", i], message: "Grupo repetido." });
      grupos.add(t.destination_id);
      if (c.content_type === "price_list_general" && !t.list_ref) {
        ctx.addIssue({ code: "custom", path: ["targets", i, "list_ref"], message: "Indicá qué lista usa este grupo." });
      }
    }
  });

export const campanaPausaSchema = z.object({ paused: z.boolean() }).strict();

export const aprobadorSchema = z.object({ contact_id: z.string().uuid() }).strict();

export type FuenteNueva = z.infer<typeof fuenteNuevaSchema>;
export type DestinoNuevo = z.infer<typeof destinoNuevoSchema>;
export type DestinoCambio = z.infer<typeof destinoCambioSchema>;
export type FuentePausa = z.infer<typeof fuentePausaSchema>;
export type CampanaEntrada = z.infer<typeof campanaSchema>;
