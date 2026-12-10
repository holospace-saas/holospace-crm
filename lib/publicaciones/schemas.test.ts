import { describe, expect, it } from "vitest";

import { destinoNuevoSchema, fuenteNuevaSchema, gradeSchema } from "./schemas";

const slot = { weekday: 1, local_time: "10:00", content_type: "price_list_general", list_ref: "7", format: "text" } as const;

describe("grade", () => {
  it("acepta una celda válida con valores por defecto (manual, texto, activa)", () => {
    const r = gradeSchema.parse({ slots: [slot] });
    expect(r.slots[0]).toMatchObject({ approval_mode: "manual", enabled: true, product_index: null });
  });

  it("la lista de precios exige lista y solo sale como texto", () => {
    expect(gradeSchema.safeParse({ slots: [{ ...slot, list_ref: null }] }).success).toBe(false);
    expect(gradeSchema.safeParse({ slots: [{ ...slot, format: "image" }] }).success).toBe(false);
  });

  it("producto N exige el número; los otros tipos no lo llevan", () => {
    expect(gradeSchema.safeParse({ slots: [{ weekday: 2, local_time: "12:00", content_type: "product_n", format: "image" }] }).success).toBe(false);
    expect(gradeSchema.safeParse({ slots: [{ weekday: 2, local_time: "12:00", content_type: "product_n", product_index: 3, format: "image" }] }).success).toBe(true);
    expect(gradeSchema.safeParse({ slots: [{ weekday: 2, local_time: "12:00", content_type: "picks_list", product_index: 3 }] }).success).toBe(false);
  });

  it("no repite día y hora, y la hora tiene que ser HH:MM válida", () => {
    expect(gradeSchema.safeParse({ slots: [slot, { ...slot, list_ref: "8" }] }).success).toBe(false);
    for (const hora of ["24:00", "9:00", "10:60", "10"]) expect(gradeSchema.safeParse({ slots: [{ ...slot, local_time: hora }] }).success).toBe(false);
  });
});

describe("fuente y destino", () => {
  it("la fuente exige https y saca la barra final", () => {
    expect(fuenteNuevaSchema.safeParse({ name: "Sitio", base_url: "http://poke.com.ar", api_key: "x".repeat(20) }).success).toBe(false);
    expect(fuenteNuevaSchema.parse({ name: "Sitio", base_url: "https://poke.com.ar/", api_key: "x".repeat(20) }).base_url).toBe("https://poke.com.ar");
    expect(fuenteNuevaSchema.safeParse({ name: "Sitio", base_url: "https://poke.com.ar", api_key: "corta" }).success).toBe(false);
  });

  it("el destino trae tope 5 y zona de Buenos Aires por defecto, y rechaza una zona inexistente", () => {
    const d = destinoNuevoSchema.parse({ group_id: "11111111-1111-4111-8111-111111111111", name: "Cantón - Referencias" });
    expect(d).toMatchObject({ daily_cap: 5, timezone: "America/Argentina/Buenos_Aires", source_id: null });
    expect(destinoNuevoSchema.safeParse({ group_id: "11111111-1111-4111-8111-111111111111", name: "x", timezone: "Marte/Olimpo" }).success).toBe(false);
  });
});
