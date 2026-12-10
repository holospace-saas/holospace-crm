import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/messaging/media/url-de-midia-externa", () => ({
  assertUrlDeMidiaSegura: vi.fn(async (u: string) => {
    if (u.includes("10.0.0.1")) throw new Error("unsafe_url:private");
  }),
}));

import {
  FuenteError,
  elegirPieza,
  pedirLista,
  pedirManifiesto,
  resolverCelda,
  textoDeLosElegidos,
  textoDeProducto,
  type Fetcher,
  type FuenteConectada,
  type Manifiesto,
} from "./fuente";

const f: FuenteConectada = { baseUrl: "https://poke.example.com", apiKey: "clave-de-prueba-0123456789" };

const semanaLista: Manifiesto["semana"] = {
  estado: "lista",
  productos: [
    { indice: 1, nombre: "Malbec Reserva", frase: "Para el asado del finde", precio: 12500 },
    { indice: 2, nombre: "Gin Premium", frase: "", precio: 38900 },
  ],
  archivos: [
    { nombre: "todas-post.png", tipo: "flyer", formato: "post", indice: null, url: "https://poke.example.com/u/todas-post.png", bytes: 1000 },
    { nombre: "todas-historia.png", tipo: "flyer", formato: "historia", indice: null, url: "https://poke.example.com/u/todas-historia.png", bytes: 1000 },
    { nombre: "01-malbec-post.png", tipo: "flyer", formato: "post", indice: 1, url: "https://poke.example.com/u/01-malbec-post.png", bytes: 900 },
    { nombre: "poke-todas.mp4", tipo: "reel", formato: null, indice: null, url: "https://poke.example.com/u/poke-todas.mp4", bytes: 5000 },
    { nombre: "poke-02-gin.mp4", tipo: "reel", formato: null, indice: 2, url: "https://poke.example.com/u/poke-02-gin.mp4", bytes: 4000 },
  ],
};

function sitio(manifiesto: Manifiesto["semana"], texto = "*Lista Cantón*\nMalbec $12.500"): { fetcher: Fetcher; llamadas: string[]; claves: string[] } {
  const llamadas: string[] = [];
  const claves: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    llamadas.push(url);
    claves.push(init.headers["X-Publicaciones-Key"] ?? "");
    if (url.endsWith("/manifiesto")) {
      return new Response(
        JSON.stringify({ version: 1, generado_en: "2026-12-14T12:00:00Z", listas: [{ ref: "7", nombre: "Cantón", tipo: "retail" }], semana: manifiesto }),
        { status: 200 },
      );
    }
    const m = /lista\/(\d+)$/.exec(url);
    if (m) return new Response(JSON.stringify({ version: 1, ref: m[1], nombre: "Cantón", texto }), { status: 200 });
    return new Response("no", { status: 404 });
  };
  return { fetcher, llamadas, claves };
}

describe("textos de la semana", () => {
  it("un producto: nombre, frase y precio con puntos de miles; sin frase no deja línea vacía", () => {
    expect(textoDeProducto(semanaLista.productos[0]!)).toBe("*Malbec Reserva*\nPara el asado del finde\n$12.500");
    expect(textoDeProducto(semanaLista.productos[1]!)).toBe("*Gin Premium*\n$38.900");
  });

  it("los elegidos salen en orden de índice", () => {
    const t = textoDeLosElegidos([...semanaLista.productos].reverse());
    expect(t.indexOf("Malbec")).toBeLessThan(t.indexOf("Gin"));
    expect(t.startsWith("*Esta semana*")).toBe(true);
  });
});

describe("elegir la pieza", () => {
  it("flyer: solo en formato post; reel: el que tiene el índice; índice null = el de todas", () => {
    expect(elegirPieza(semanaLista, "flyer", null)?.nombre).toBe("todas-post.png");
    expect(elegirPieza(semanaLista, "flyer", 1)?.nombre).toBe("01-malbec-post.png");
    expect(elegirPieza(semanaLista, "reel", null)?.nombre).toBe("poke-todas.mp4");
    expect(elegirPieza(semanaLista, "reel", 2)?.mime).toBe("video/mp4");
    expect(elegirPieza(semanaLista, "flyer", 2)).toBeNull();
  });
});

describe("cliente del sitio", () => {
  it("manda la clave en la cabecera y valida el manifiesto", async () => {
    const s = sitio(semanaLista);
    const m = await pedirManifiesto(f, s.fetcher);
    expect(m.semana.productos).toHaveLength(2);
    expect(s.claves).toEqual([f.apiKey]);
    expect(s.llamadas[0]).toBe("https://poke.example.com/wp-json/wc-whatsapp-builder/v1/publicaciones/manifiesto");
  });

  it("respuesta con otra forma: respuesta_invalida; HTTP de error: sitio_no_responde", async () => {
    const malo: Fetcher = async () => new Response(JSON.stringify({ version: 2 }), { status: 200 });
    await expect(pedirManifiesto(f, malo)).rejects.toMatchObject({ code: "respuesta_invalida" });
    const caido: Fetcher = async () => new Response("x", { status: 502 });
    await expect(pedirManifiesto(f, caido)).rejects.toMatchObject({ code: "sitio_no_responde" });
    const roto: Fetcher = async () => {
      throw new Error("red");
    };
    await expect(pedirManifiesto(f, roto)).rejects.toMatchObject({ code: "sitio_no_responde" });
  });

  it("no habla con una dirección privada y la referencia de lista tiene que ser numérica", async () => {
    const s = sitio(semanaLista);
    await expect(pedirManifiesto({ ...f, baseUrl: "https://10.0.0.1" }, s.fetcher)).rejects.toMatchObject({ code: "sitio_no_responde" });
    expect(s.llamadas).toHaveLength(0);
    await expect(pedirLista(f, "../etc", s.fetcher)).rejects.toBeInstanceOf(FuenteError);
  });
});

describe("resolver una celda de la grade", () => {
  const celda = (o: Partial<Parameters<typeof resolverCelda>[0]>) => ({
    content_type: "price_list_general" as const,
    product_index: null,
    list_ref: "7",
    format: "text" as const,
    ...o,
  });

  it("lista general: el texto de la lista elegida", async () => {
    const r = await resolverCelda(celda({}), f, sitio(semanaLista).fetcher);
    expect(r.texto).toContain("Lista Cantón");
    expect(r.pieza).toBeNull();
    expect(r.origen.lista).toBe("Cantón");
  });

  it("lista general sin lista, como imagen o vacía: no hay contenido", async () => {
    const s = sitio(semanaLista, "   ");
    await expect(resolverCelda(celda({ list_ref: null }), f, s.fetcher)).rejects.toMatchObject({ code: "contenido_no_disponible" });
    await expect(resolverCelda(celda({ format: "image" }), f, s.fetcher)).rejects.toMatchObject({ code: "contenido_no_disponible" });
    await expect(resolverCelda(celda({}), f, s.fetcher)).rejects.toMatchObject({ code: "contenido_no_disponible" });
  });

  it("los elegidos: texto, flyer o reel de todas", async () => {
    const s = sitio(semanaLista);
    expect((await resolverCelda(celda({ content_type: "picks_list", list_ref: null }), f, s.fetcher)).texto).toContain("Esta semana");
    const img = await resolverCelda(celda({ content_type: "picks_list", list_ref: null, format: "image" }), f, s.fetcher);
    expect(img.pieza?.nombre).toBe("todas-post.png");
    const reel = await resolverCelda(celda({ content_type: "picks_list", list_ref: null, format: "reel" }), f, s.fetcher);
    expect(reel.pieza?.nombre).toBe("poke-todas.mp4");
  });

  it("producto N: su texto y su pieza; sin producto o sin pieza, no hay contenido", async () => {
    const s = sitio(semanaLista);
    const p1 = await resolverCelda(celda({ content_type: "product_n", product_index: 1, list_ref: null, format: "image" }), f, s.fetcher);
    expect(p1.texto).toContain("Malbec Reserva");
    expect(p1.pieza?.nombre).toBe("01-malbec-post.png");
    expect(p1.origen.produto).toBe(1);
    await expect(
      resolverCelda(celda({ content_type: "product_n", product_index: 5, list_ref: null }), f, s.fetcher),
    ).rejects.toMatchObject({ code: "contenido_no_disponible" });
    await expect(
      resolverCelda(celda({ content_type: "product_n", product_index: 2, list_ref: null, format: "image" }), f, s.fetcher),
    ).rejects.toMatchObject({ code: "contenido_no_disponible" });
  });

  it("si las piezas de la semana no están listas, no se inventa nada", async () => {
    const s = sitio({ ...semanaLista, estado: "generando" });
    await expect(resolverCelda(celda({ content_type: "picks_list", list_ref: null }), f, s.fetcher)).rejects.toMatchObject({
      code: "contenido_no_disponible",
    });
  });
});
