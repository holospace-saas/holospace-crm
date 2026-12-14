import { describe, expect, it } from "vitest";

import { estadoDeCorrida, peorEstado, totalesDe, type EnvioDelResultado } from "./resultados";

describe("resultados: el total dice la verdad", () => {
  it("cada final tiene su estado", () => {
    expect(estadoDeCorrida("sent", null)).toBe("salio");
    expect(estadoDeCorrida("failed", "tres_intentos")).toBe("no_salio");
    expect(estadoDeCorrida("failed", "sin_confirmar")).toBe("sin_confirmar");
    expect(estadoDeCorrida("expired", "sin_aprobacion_a_tiempo")).toBe("no_salio");
    expect(estadoDeCorrida("expired", "marca_en_pausa")).toBe("en_pausa");
    expect(estadoDeCorrida("approved", "reintentando")).toBe("reintentando");
    expect(estadoDeCorrida("awaiting_approval", null)).toBe("pendiente");
  });

  it("un grupo que no recibió pesa más que ocho que sí, y la pausa no cuenta como falla", () => {
    expect(peorEstado(["salio", "salio", "no_salio"])).toBe("no_salio");
    const g = (estado: EnvioDelResultado["estado"]) => ({ corridaId: "c", reenviable: false, grupo: "x", estado, motivo: null, cuando: null, aprobada: null, intentos: [] });
    const e = (estado: EnvioDelResultado["estado"], grupos: EnvioDelResultado["grupos"], total = grupos.length): EnvioDelResultado => ({ clave: "k", salida: "", campana: null, marcaId: null, total, estado, motivo: null, grupos });
    const t = totalesDe([e("no_salio", [...Array.from({ length: 8 }, () => g("salio")), g("no_salio")]), e("no_salio", [], 6), e("en_pausa", [], 9)]);
    expect(t).toMatchObject({ salio: 8, no_salio: 7, en_pausa: 9, esperados: 15 });
  });
});
