import { describe, expect, it } from "vitest";

import {
  controlesDeCampana,
  grillaDeHorarios,
  horariosDeGrilla,
  planDelDia,
  restantesDeLaMarca,
  resumenDeHorario,
  textoDelAvisoDeMarca,
  type CampanaDelPlan,
  type DestinoDelPlan,
  type MarcaDelPlan,
} from "./plan";

const TZ = "America/Argentina/Buenos_Aires";
const dia = (n: number) => ["", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"][n]!;
// Lunes 14/12/2026; Buenos Aires = UTC-3.
const HOY = { y: 2026, mo: 12, d: 14 };
const a = (hora: string) => new Date(`2026-12-14T${hora}:00-03:00`);

const destinos: DestinoDelPlan[] = [
  { id: "hol", name: "Holospace", paused: false, daily_cap: 6, send_until: null },
  { id: "vqp", name: "V,O,Q Puertos", paused: true, daily_cap: 6, send_until: "20:00" },
  { id: "gas", name: "Gastronomía El Cantón", paused: false, daily_cap: 3, send_until: "20:00" },
];
const poke: MarcaDelPlan = { id: "poke", name: "Póke", en_pausa: false, resumed_at: null };

function campana(over: Partial<CampanaDelPlan>): CampanaDelPlan {
  return { id: "c1", name: "Póke · Listado de importados", source_id: "poke", paused: false, stagger_minutes: 3, slots: [], targets: [{ destination_id: "hol" }], ...over };
}

describe("grilla de horarios", () => {
  it("permite varios horarios el mismo día y vuelve a los mismos horarios", () => {
    const slots = [
      { weekday: 1, local_time: "11:00", product_index: null },
      { weekday: 1, local_time: "19:30", product_index: null },
      { weekday: 2, local_time: "19:30", product_index: null },
    ];
    const g = grillaDeHorarios(slots);
    expect(g.map((f) => f.hora)).toEqual(["11:00", "19:30"]);
    expect([...g[1]!.dias.keys()]).toEqual([1, 2]);
    expect(horariosDeGrilla(g, false)).toEqual(slots);
  });

  it("resume agrupando por hora, o día por día con el producto", () => {
    const slots = [
      { weekday: 1, local_time: "11:00:00", product_index: null },
      { weekday: 3, local_time: "11:00", product_index: null },
      { weekday: 2, local_time: "19:30", product_index: null },
    ];
    expect(resumenDeHorario(slots, dia, false)).toBe("Lun, Mié 11:00 · Mar 19:30");
    const prod = [
      { weekday: 4, local_time: "17:00", product_index: 2 },
      { weekday: 2, local_time: "17:00", product_index: 1 },
    ];
    expect(resumenDeHorario(prod, dia, true)).toBe("Mar 17:00 (1) · Jue 17:00 (2)");
  });
});

describe("controles al guardar", () => {
  it("dice a qué hora recibe el último grupo, avisa límite, máximo y grupo pausado", () => {
    const c = { id: "c1", stagger_minutes: 12, slots: [{ weekday: 1, local_time: "19:40", product_index: null }], targets: [{ destination_id: "hol" }, { destination_id: "vqp" }, { destination_id: "gas" }] };
    const otras = [
      { id: "c2", name: "C2", paused: false, slots: [1, 1, 1].map((w, i) => ({ weekday: w, local_time: `1${i}:00`, product_index: null })), targets: [{ destination_id: "gas" }] },
      { id: "c3", name: "C3", paused: true, slots: [{ weekday: 1, local_time: "09:00", product_index: null }], targets: [{ destination_id: "gas" }] },
    ];
    const r = controlesDeCampana(c, destinos, otras);
    expect(r).toContainEqual({ tipo: "ultimo_grupo", hora: "20:04" });
    expect(r).toContainEqual({ tipo: "despues_del_limite", grupo: "Gastronomía El Cantón", hora: "20:04", limite: "20:00", dia: 1 });
    // 1 de esta + 3 de c2 (c3 está pausada y no cuenta) = 4 > 3.
    expect(r).toContainEqual({ tipo: "supera_el_maximo", grupos: [{ grupo: "Gastronomía El Cantón", dias: [1], envios: 4, maximo: 3 }] });
    expect(r).toContainEqual({ tipo: "grupos_pausados", grupos: ["V,O,Q Puertos"] });
  });

  it("nombra la otra campaña que ya sale a esa hora en los mismos grupos (aunque esté pausada)", () => {
    const c = { id: "nueva", stagger_minutes: 3, slots: [{ weekday: 2, local_time: "19:30", product_index: null }, { weekday: 3, local_time: "11:00", product_index: null }], targets: [{ destination_id: "hol" }] };
    const otras = [
      { id: "vieja", name: "Póke · Lista Importados · 19:30", paused: true, slots: [{ weekday: 2, local_time: "19:30:00", product_index: null }], targets: [{ destination_id: "hol" }] },
      { id: "ajena", name: "Otra en otro grupo", paused: false, slots: [{ weekday: 3, local_time: "11:00", product_index: null }], targets: [{ destination_id: "gas" }] },
    ];
    expect(controlesDeCampana(c, destinos, otras)).toContainEqual({ tipo: "horario_ocupado", choques: [{ dia: 2, hora: "19:30", campana: "Póke · Lista Importados · 19:30" }] });
  });

  it("sin horarios o sin grupos no hay nada que controlar", () => {
    expect(controlesDeCampana({ id: null, stagger_minutes: 3, slots: [], targets: [{ destination_id: "hol" }] }, destinos, [])).toEqual([]);
  });
});

describe("plan del día", () => {
  const base = { hoy: HOY, weekday: 1, timezone: TZ, destinos, corridas: [] };
  const slot = (id: string, hora: string) => ({ id, weekday: 1, local_time: hora, product_index: null });

  it("programada antes de la hora, sin grupos pausados ni fuera de su límite", () => {
    const c = campana({ slots: [slot("s1", "19:30"), { ...slot("s2", "11:00"), weekday: 2 }], targets: [{ destination_id: "hol" }, { destination_id: "vqp" }] });
    const p = planDelDia({ ...base, now: a("14:00"), campanas: [c], marcas: [poke] });
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ hora: "19:30", estado: "programada", grupos: 1, gruposPausados: 1, marca: "Póke" });
  });

  it("marca frenada: frenada si todavía no es la hora; no salió si ya pasó", () => {
    const c = campana({ slots: [slot("s1", "11:00"), slot("s2", "17:00")] });
    const p = planDelDia({ ...base, now: a("14:00"), campanas: [c], marcas: [{ ...poke, en_pausa: true }] });
    expect(p.map((x) => [x.hora, x.estado, x.motivo])).toEqual([
      ["11:00", "no_salio", "marca_en_pausa"],
      ["17:00", "frenada", null],
    ]);
  });

  it("reanudada después del horario: lo de antes no salió por la pausa", () => {
    const c = campana({ slots: [slot("s1", "11:00"), slot("s2", "17:00")] });
    const p = planDelDia({ ...base, now: a("14:00"), campanas: [c], marcas: [{ ...poke, resumed_at: a("13:57").toISOString() }] });
    expect(p.map((x) => x.estado)).toEqual(["no_salio", "programada"]);
  });

  it("con corridas manda el estado de las corridas", () => {
    const c = campana({ slots: [slot("s1", "10:00"), slot("s2", "15:00")], targets: [{ destination_id: "hol" }, { destination_id: "gas" }] });
    const corridas = [
      { id: "r1", destination_id: "hol", campaign_slot_id: "s1", scheduled_for: a("10:00").toISOString(), state: "sent", state_reason: null, sent_at: a("10:01").toISOString() },
      { id: "r2", destination_id: "gas", campaign_slot_id: "s1", scheduled_for: a("10:03").toISOString(), state: "sent", state_reason: null, sent_at: a("10:04").toISOString() },
      { id: "r3", destination_id: "hol", campaign_slot_id: "s2", scheduled_for: a("15:00").toISOString(), state: "awaiting_approval", state_reason: null, sent_at: null },
    ];
    const p = planDelDia({ ...base, now: a("14:20"), campanas: [c], marcas: [poke], corridas });
    expect(p[0]).toMatchObject({ estado: "enviada", enviadas: 2, primerEnvio: a("10:01").toISOString(), ultimoEnvio: a("10:04").toISOString() });
    expect(p[1]).toMatchObject({ estado: "espera_ok", pendientes: ["r3"] });
  });

  it("una corrida de hoy cuyo horario ya no existe aparece igual, sin campaña, con su estado real", () => {
    const c = campana({ slots: [slot("s1", "17:00")] });
    const corridas = [{ id: "r9", destination_id: "hol", campaign_slot_id: null, scheduled_for: a("10:00").toISOString(), state: "sent", state_reason: null, sent_at: a("10:02").toISOString() }];
    const p = planDelDia({ ...base, now: a("14:00"), campanas: [c], marcas: [poke], corridas });
    expect(p.map((x) => [x.hora, x.campana, x.estado, x.enviadas])).toEqual([
      ["10:00", "", "enviada", 1],
      ["17:00", "Póke · Listado de importados", "programada", 0],
    ]);
  });

  it("campaña pausada; y todos los grupos pausados es «sin grupos»", () => {
    const pausada = campana({ id: "c2", paused: true, slots: [slot("s1", "17:00")] });
    const sinGrupos = campana({ id: "c3", slots: [slot("s3", "17:00")], targets: [{ destination_id: "vqp" }] });
    const p = planDelDia({ ...base, now: a("14:00"), campanas: [pausada, sinGrupos], marcas: [poke] });
    expect(p.map((x) => x.estado).sort()).toEqual(["pausada", "sin_grupos"]);
  });

  it("restantes de la marca: solo lo que todavía puede salir", () => {
    const c = campana({ slots: [slot("s1", "11:00"), slot("s2", "17:00"), slot("s3", "19:30")] });
    const p = planDelDia({ ...base, now: a("14:00"), campanas: [c], marcas: [{ ...poke, en_pausa: true }] });
    expect(restantesDeLaMarca(p, "poke", a("14:00"))).toEqual([
      { hora: "17:00", campana: "Póke · Listado de importados", grupos: 1 },
      { hora: "19:30", campana: "Póke · Listado de importados", grupos: 1 },
    ]);
  });
});

describe("aviso de marca", () => {
  const r = [
    { hora: "17:00", campana: "Póke · Las 6 elegidas", grupos: 9 },
    { hora: "19:30", campana: "Póke · Listado de nacionales", grupos: 9 },
  ];
  it("reanudada dice quién y qué sale hoy", () => {
    expect(textoDelAvisoDeMarca("reanudada", "Póke", "Javi", r)).toBe(
      "Póke reanudada por Javi. Hoy salen 17:00 Póke · Las 6 elegidas, 19:30 Póke · Listado de nacionales, a 9 grupos. Cada envío pide el OK acá 45 minutos antes.",
    );
  });
  it("frenada dice qué deja de salir; la de los lunes, qué hacer", () => {
    expect(textoDelAvisoDeMarca("frenada", "Póke", "Javi", r.slice(0, 1))).toContain("Hoy deja de salir 17:00 Póke · Las 6 elegidas.");
    expect(textoDelAvisoDeMarca("frenada", "Póke", "Javi", r)).toContain("Hoy dejan de salir 17:00");
    expect(textoDelAvisoDeMarca("frenada_por_la_regla_de_los_lunes", "Póke", null, [])).toBe(
      "Póke quedó frenada desde hoy 00:00 por la regla de los lunes. Reanudala en Publicaciones › Marcas cuando las listas de esta semana estén cargadas.",
    );
  });
  it("sin emojis ni rayas largas", () => {
    for (const t of [textoDelAvisoDeMarca("reanudada", "Póke", "Javi", r), textoDelAvisoDeMarca("frenada", "Póke", null, r), textoDelAvisoDeMarca("frenada_por_la_regla_de_los_lunes", "Póke", null, r)]) {
      expect(t).not.toMatch(/[–—]|\p{Extended_Pictographic}/u);
    }
  });
});
