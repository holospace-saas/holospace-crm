import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

// La guarda de direcciones ya la prueba fuente.test.ts; acá el sitio es el de los fixtures.
vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({ assertUrlDeMidiaSegura: vi.fn(async () => undefined) }));

import { FuenteError, pedirLista, pedirManifiesto, resolverCelda, type Fetcher } from "./fuente";

// Respuestas reales del endpoint de publicaciones de site-poke (rama feat/publicaciones-api),
// capturadas del WordPress local de Póke el 10/12/2026. Si el endpoint cambia de contrato,
// se vuelven a capturar y esta prueba avisa de lo que el CRM ya no entiende.
const real = (nombre: string) => readFileSync(join(__dirname, "fixtures", nombre), "utf8");

const CLAVE = "clave-de-prueba-0123456789";
const f = { baseUrl: "https://poke.example.com", apiKey: CLAVE };

const sitio: Fetcher = async (url, init) => {
  if (init.headers["X-Publicaciones-Key"] !== CLAVE) return new Response("{}", { status: 401 });
  if (url.endsWith("/manifiesto")) return new Response(real("poke-manifiesto.json"), { status: 200 });
  if (url.endsWith("/lista/3312")) return new Response(real("poke-lista-nacionales.json"), { status: 200 });
  return new Response("{}", { status: 404 });
};

describe("contrato con el sitio real de Póke", () => {
  it("el manifiesto real lo entiende el CRM y trae las listas", async () => {
    const m = await pedirManifiesto(f, sitio);
    expect(m.listas.map((l) => l.nombre)).toContain("Promocion Nacionales");
  });

  it("la lista real sale como texto de WhatsApp con precios", async () => {
    const r = await resolverCelda({ content_type: "price_list_general", product_index: null, list_ref: "3312", format: "text" }, f, sitio);
    expect(r.origen.lista).toBe("Promocion Nacionales");
    expect(r.texto).toMatch(/\$\d/);
    expect(r.pieza).toBeNull();
  });

  it("una lista que no existe en el sitio no se publica", async () => {
    await expect(pedirLista(f, "999999", sitio)).rejects.toBeInstanceOf(FuenteError);
  });

  it("con las piezas de la semana sin generar no se inventa contenido", async () => {
    const e = await resolverCelda({ content_type: "picks_list", product_index: null, list_ref: null, format: "text" }, f, sitio).catch((x) => x);
    expect(e).toBeInstanceOf(FuenteError);
    expect((e as FuenteError).code).toBe("contenido_no_disponible");
  });
});
