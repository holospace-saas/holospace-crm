import { describe, expect, it } from "vitest";

import { totalesDe, type EnvioDelResultado, type EstadoDeResultado } from "./resultados";
import { horaDelResumen, textoDelResumen } from "./resumen";

const g = (estado: EstadoDeResultado, motivo: string | null = null) => ({ corridaId: "c", reenviable: false, grupo: "x", estado, motivo, cuando: null, aprobada: null, intentos: [] });
const envio = (salida: string, campana: string, grupos: EnvioDelResultado["grupos"], estado: EstadoDeResultado): EnvioDelResultado => ({ clave: campana, salida, campana, marcaId: null, total: grupos.length, estado, motivo: null, grupos });
const dia = (envios: EnvioDelResultado[]) => ({ fecha: "2026-12-14", envios, totales: totalesDe(envios) });

describe("resumen de las 21:00", () => {
  it("con el día del 14/12: cuánto salió, qué no y por qué", () => {
    const txt = textoDelResumen(dia([
      envio("2026-12-14T18:00:00Z", "AmberOak · Las 4 de la semana", [g("salio")], "salio"),
      envio("2026-12-14T20:00:00Z", "Póke · Las 6 elegidas", [g("no_salio", "sin_aprobacion_a_tiempo")], "no_salio"),
      envio("2026-12-14T22:30:00Z", "Póke · Listado de nacionales", [g("salio"), g("no_salio", "tres_intentos"), g("sin_confirmar", "sin_confirmar")], "no_salio"),
    ]))!;
    expect(txt).toContain("Resumen de hoy, 14/12");
    expect(txt).toContain("Salieron 2 de 5 envíos");
    expect(txt).toContain("• 17:00 Póke · Las 6 elegidas: no se pudo pedir la aprobación a tiempo");
    expect(txt).toContain("• 19:30 Póke · Listado de nacionales (1 de 3 grupos): WhatsApp falló en los 3 intentos");
    expect(txt).toContain("Sin confirmar");
  });

  it("todo bien lo dice en una línea; un día sin envíos no manda nada", () => {
    expect(textoDelResumen(dia([envio("2026-12-14T18:00:00Z", "A", [g("salio"), g("salio")], "salio")]))).toContain("Salieron todos: 2 de 2");
    expect(textoDelResumen(dia([envio("2026-12-14T18:00:00Z", "A", [g("en_pausa")], "en_pausa")]))).toBeNull();
  });

  it("sale a las 21:00; si algo sigue abierto espera hasta las 22:00", () => {
    expect(horaDelResumen(20 * 60 + 59, 0)).toBe(false);
    expect(horaDelResumen(21 * 60, 0)).toBe(true);
    expect(horaDelResumen(21 * 60, 2)).toBe(false);
    expect(horaDelResumen(22 * 60, 2)).toBe(true);
    expect(horaDelResumen(23 * 60, 0)).toBe(false);
  });
});
