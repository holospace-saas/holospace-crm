import { describe, expect, it } from "vitest";

import { campanaSchema, destinoCambioSchema, destinoNuevoSchema, fuenteNuevaSchema, fuentePausaSchema } from "./schemas";

const G = "11111111-1111-4111-8111-111111111111";
const base = {
  name: "Las 6 de la semana",
  content_type: "picks_list",
  format: "reel",
  slots: [{ weekday: 1, local_time: "10:00" }],
  targets: [{ destination_id: G }],
} as const;

describe("campaña", () => {
  it("acepta una campaña válida con valores por defecto (manual, 5 min entre grupos, activa)", () => {
    const r = campanaSchema.parse(base);
    expect(r).toMatchObject({ approval_mode: "manual", stagger_minutes: 5, paused: false, header_text: null, footer_text: null });
  });

  it("la lista de precios solo sale como texto y cada grupo trae su lista", () => {
    const lista = { ...base, content_type: "price_list_general", format: "text", targets: [{ destination_id: G, list_ref: "7" }] };
    expect(campanaSchema.safeParse(lista).success).toBe(true);
    expect(campanaSchema.safeParse({ ...lista, format: "image" }).success).toBe(false);
    expect(campanaSchema.safeParse({ ...lista, targets: [{ destination_id: G }] }).success).toBe(false);
  });

  it("producto N exige el número en cada horario; los otros contenidos no lo llevan", () => {
    const prod = { ...base, content_type: "product_n", format: "image" };
    expect(campanaSchema.safeParse(prod).success).toBe(false);
    expect(campanaSchema.safeParse({ ...prod, slots: [{ weekday: 2, local_time: "13:00", product_index: 3 }] }).success).toBe(true);
    expect(campanaSchema.safeParse({ ...base, slots: [{ weekday: 2, local_time: "13:00", product_index: 3 }] }).success).toBe(false);
  });

  it("no repite horario ni grupo, y la hora es HH:MM válida", () => {
    const h = { weekday: 1, local_time: "10:00" };
    expect(campanaSchema.safeParse({ ...base, slots: [h, h] }).success).toBe(false);
    expect(campanaSchema.safeParse({ ...base, targets: [{ destination_id: G }, { destination_id: G }] }).success).toBe(false);
    for (const hora of ["24:00", "9:00", "10:60", "10"]) {
      expect(campanaSchema.safeParse({ ...base, slots: [{ weekday: 1, local_time: hora }] }).success).toBe(false);
    }
  });

  it("encabezado y pie vacíos se guardan como nulos y se recortan", () => {
    const r = campanaSchema.parse({ ...base, header_text: "   ", footer_text: "  Pedí por WhatsApp  " });
    expect(r.header_text).toBeNull();
    expect(r.footer_text).toBe("Pedí por WhatsApp");
  });
});

describe("fuente y destino", () => {
  it("la fuente exige https y saca la barra final", () => {
    expect(fuenteNuevaSchema.safeParse({ name: "Sitio", base_url: "http://poke.com.ar", api_key: "x".repeat(20) }).success).toBe(false);
    expect(fuenteNuevaSchema.parse({ name: "Sitio", base_url: "https://poke.com.ar/", api_key: "x".repeat(20) }).base_url).toBe("https://poke.com.ar");
    expect(fuenteNuevaSchema.safeParse({ name: "Sitio", base_url: "https://poke.com.ar", api_key: "corta" }).success).toBe(false);
  });

  it("el destino trae tope 5 y zona de Buenos Aires por defecto, y rechaza una zona inexistente", () => {
    const d = destinoNuevoSchema.parse({ group_id: G, name: "Cantón - Referencias" });
    expect(d).toMatchObject({ daily_cap: 5, timezone: "America/Argentina/Buenos_Aires" });
    expect(destinoNuevoSchema.safeParse({ group_id: G, name: "x", timezone: "Marte/Olimpo" }).success).toBe(false);
  });
});

describe("pausa de la marca y hora límite", () => {
  it("la pausa acepta pausar, retomar y la de cada lunes; nada vacío ni otra acción", () => {
    expect(fuentePausaSchema.parse({ accion: "retomar" })).toEqual({ accion: "retomar" });
    expect(fuentePausaSchema.parse({ weekly_pause: true })).toEqual({ weekly_pause: true });
    expect(fuentePausaSchema.safeParse({}).success).toBe(false);
    expect(fuentePausaSchema.safeParse({ accion: "borrar" }).success).toBe(false);
    expect(fuentePausaSchema.safeParse({ accion: "pausar", paused: true }).success).toBe(false);
  });

  it("la hora límite del grupo es HH:MM, y null la saca", () => {
    expect(destinoCambioSchema.parse({ send_until: "20:00" })).toEqual({ send_until: "20:00" });
    expect(destinoCambioSchema.parse({ send_until: null })).toEqual({ send_until: null });
    expect(destinoCambioSchema.safeParse({ send_until: "8pm" }).success).toBe(false);
    expect(destinoCambioSchema.safeParse({ send_until: "24:00" }).success).toBe(false);
  });
});
