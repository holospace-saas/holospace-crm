import { describe, expect, it } from "vitest";

import {
  gruposDeLaVistaPrevia,
  rodarPublicaciones,
  textoDelAviso,
  type CorridaFila,
  type DestinoActivo,
  type Efectos,
  type EstadoDeCorrida,
  type Repo,
  type SlotDeDestino,
} from "./ejecucion";
import { interpretarRespuesta } from "./aprobacion";
import { FuenteError } from "./fuente";
import { clasificarMensaje, motivoManual, type Intento, type ResultadoDeIntento } from "./intentos";

const TZ = "America/Argentina/Buenos_Aires";
const ORG = "org-1";

function slot(o: Partial<SlotDeDestino> = {}): SlotDeDestino {
  return {
    id: "slot-1",
    weekday: 1, // lunes: 14/12/2026
    local_time: "10:00",
    enabled: true,
    content_type: "price_list_general",
    product_index: null,
    list_ref: "7",
    format: "text",
    approval_mode: "manual",
    grupo_aprobacion: null,
    campaign_id: "camp-1",
    campaign_name: "Lista Importados · Texto",
    source_id: "src-1",
    header_text: null,
    footer_text: null,
    ...o,
  };
}

function destino(o: Partial<DestinoActivo> = {}): DestinoActivo {
  return {
    id: "dest-1",
    organizationId: ORG,
    channelSessionId: "ses-1",
    name: "Holspace",
    dailyCap: 5,
    timezone: TZ,
    paused: false,
    group: { chatId: "1203@g.us", conversationId: "conv-grupo", enabled: true },
    slots: [slot()],
    aprobador: { contactId: "diego", conversationId: "conv-diego" },
    ...o,
  };
}

function mundo(d: DestinoActivo, opciones: { enviadasHoy?: number; manualesHoy?: number; hermana?: string | null } = {}) {
  const corridas: CorridaFila[] = [];
  const respuestas: Array<string | null> = [];
  const enviados: string[] = [];
  const previews: string[] = [];
  const leidas: string[] = [];
  const avisos: Array<{ corrida: string; decision: string; texto: string }> = [];
  const intentos: Array<Intento & { clave: string }> = [];
  const recordatorios: string[] = [];
  const fallas: Array<{ lotes: readonly string[]; texto: string }> = [];
  const cambios = new Map<string, { motivo: string | null; cuando: Date }>();
  let resultados: ResultadoDeIntento[] = [];
  let reloj = new Date(0);
  let avisoFalla = false;
  let ritmoPermite = true;
  let resolver: () => Promise<{ texto: string; pieza: null; origen: { lista: string | null; produto: number | null } }> = async () => ({
    texto: "*Lista Holspace*\nMalbec $12.500",
    pieza: null,
    origen: { lista: "Lista", produto: null },
  });
  let sentToday = opciones.enviadasHoy ?? 0;

  const repo: Repo = {
    orgsConFuncion: async () => [ORG],
    destinos: async () => [d],
    crearCorrida: async (c) => {
      if (corridas.some((x) => x.slotId === c.slotId && x.localDate === c.localDate)) return null;
      const f: CorridaFila = { id: `run-${corridas.length + 1}`, organizationId: c.organizationId, destinationId: c.destinationId, slotId: c.slotId, localDate: c.localDate, scheduledFor: c.scheduledFor, state: "preparing", content: null, previewMessageId: null };
      corridas.push(f);
      return f;
    },
    corridasAbiertas: async () => corridas.filter((c) => ["preparing", "awaiting_approval", "approved"].includes(c.state)).map((c) => ({ ...c })),
    cambiarEstado: async (id, desde, parche) => {
      const c = corridas.find((x) => x.id === id);
      if (!c || !desde.includes(c.state)) return false;
      if (parche.state) c.state = parche.state as EstadoDeCorrida;
      cambios.set(id, { motivo: parche.state_reason ?? null, cuando: reloj });
      if ("content" in parche) c.content = parche.content;
      if ("preview_message_id" in parche) c.previewMessageId = parche.preview_message_id ?? null;
      return true;
    },
    intentos: async (_d, _c, _q, lote) => intentos.filter((i) => i.clave === lote),
    corridasTrabadas: async (_o, antes) => corridas.filter((c) => c.state === "sending" && (cambios.get(c.id)?.cuando ?? reloj) < antes).map((c) => ({ ...c })),
    corridasConFinal: async () => corridas.map((c) => ({ slotId: c.slotId, destinationId: c.destinationId, localDate: c.localDate, scheduledFor: c.scheduledFor, state: c.state, motivo: cambios.get(c.id)?.motivo ?? null, actualizada: cambios.get(c.id)?.cuando ?? reloj })),
    avisosDeFalla: async () => new Map(fallas.flatMap((f) => f.lotes.map((l) => [l, { avisado: true, fallidos: 0 }] as const))),
    enviadasHoy: async () => sentToday,
    manualesHoy: async () => opciones.manualesHoy ?? 0,
    respuestasA: async (conv) => {
      leidas.push(conv);
      return [...respuestas];
    },
    vistaPreviaDeHermana: async () => opciones.hermana ?? null,
  };

  const fx: Efectos = {
    resolver: async () => resolver(),
    guardarPieza: async () => null,
    enviarVistaPrevia: async (_d, c) => {
      previews.push(c.id);
      return `preview-${c.id}`;
    },
    enviarAlGrupo: async (_d, c) => {
      const resultado = resultados.shift() ?? "salio";
      intentos.push({ clave: c.id, messageId: `msg-${c.id}`, cuando: reloj, resultado, detalle: null });
      if (resultado === "salio") {
        enviados.push(c.id);
        sentToday++;
      }
      return { messageId: `msg-${c.id}`, resultado };
    },
    ritmo: async () => ritmoPermite,
    avisarDecision: async (_d, _s, c, decision, texto) => {
      if (avisoFalla) throw new Error("canal caído");
      avisos.push({ corrida: c.id, decision, texto });
    },
    recordar: async (_d, _s, c) => {
      if (!recordatorios.includes(c.previewMessageId!)) recordatorios.push(c.previewMessageId!);
    },
    avisarFallas: async (_d, _s, lotes, texto) => {
      fallas.push({ lotes, texto });
    },
    resumir: async () => true,
  };

  return {
    repo,
    fx,
    corridas,
    respuestas,
    enviados,
    previews,
    leidas,
    avisos,
    intentos,
    recordatorios,
    fallas,
    falla: (...x: ResultadoDeIntento[]) => (resultados = x),
    pasada: async (hhmm: string) => {
      reloj = T(hhmm);
      return rodarPublicaciones(repo, fx, reloj);
    },
    motivo: (id: string) => cambios.get(id)?.motivo,
    avisoFalla: (v: boolean) => (avisoFalla = v),
    ritmo: (v: boolean) => (ritmoPermite = v),
    fuente: (f: typeof resolver) => (resolver = f),
  };
}

// 14/12/2026 10:00 en Buenos Aires = 13:00 UTC. El preparo empieza 45 min antes.
const T = (hhmm: string) => new Date(`2026-12-14T${hhmm}:00Z`);

describe("ciclo de una publicación", () => {
  it("antes de la ventana de preparo no existe corrida; adentro, nace una sola", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("11:00"));
    expect(w.corridas).toHaveLength(0);
    await rodarPublicaciones(w.repo, w.fx, T("12:20"));
    await rodarPublicaciones(w.repo, w.fx, T("12:21"));
    expect(w.corridas).toHaveLength(1);
  });

  it("flujo manual: prepara, pide aprobación, aprueba con 'ok' y publica una sola vez", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.corridas[0]?.state).toBe("awaiting_approval");
    expect(w.previews).toEqual(["run-1"]);
    expect(w.enviados).toHaveLength(0);

    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    expect(w.corridas[0]?.state).toBe("approved");
    expect(w.enviados).toHaveLength(0); // aún no es la hora

    const r = await rodarPublicaciones(w.repo, w.fx, T("13:01"));
    expect(r.enviadas).toBe(1);
    expect(w.corridas[0]?.state).toBe("sent");
    await rodarPublicaciones(w.repo, w.fx, T("13:02"));
    expect(w.enviados).toEqual(["run-1"]); // no se repite
  });

  it("'no' rechaza y nunca se publica", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("No");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    await rodarPublicaciones(w.repo, w.fx, T("13:05"));
    expect(w.corridas[0]?.state).toBe("rejected");
    expect(w.enviados).toHaveLength(0);
  });

  it("respuestas que no son 'ok' ni 'no' no deciden nada", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("cambiá el precio", null, "ok gracias");
    await rodarPublicaciones(w.repo, w.fx, T("12:50"));
    expect(w.corridas[0]?.state).toBe("awaiting_approval");
  });

  it("si nadie dice NO, sale a su hora (regla 7, 14/12/2026)", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    await w.pasada("12:59");
    expect(w.enviados).toHaveLength(0);
    await w.pasada("13:00");
    expect(w.enviados).toHaveLength(1);
    expect(w.corridas[0]?.state).toBe("sent");
    expect(w.avisos).toHaveLength(0);
  });

  it("un NO antes de la hora la frena", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    w.respuestas.push("no");
    await w.pasada("12:55");
    await w.pasada("13:00");
    expect(w.enviados).toHaveLength(0);
    expect(w.corridas[0]?.state).toBe("rejected");
  });

  it("un NO tardío frena los grupos que todavía no la recibieron", async () => {
    const w = mundo(destino({ slots: [slot({ offset_minutes: 6 } as never)] }));
    await w.pasada("12:30");
    w.corridas[0]!.state = "approved";
    w.corridas[0]!.previewMessageId = "preview-run-1";
    w.respuestas.push("no");
    await w.pasada("13:06");
    expect(w.enviados).toHaveLength(0);
    expect(w.corridas[0]?.state).toBe("rejected");
    expect(w.avisos[0]?.texto).toContain("no sale en los grupos que todavía no la recibieron");
  });

  it("sin vista previa no se publica: nadie pudo ver qué salía", async () => {
    const w = mundo(destino());
    w.fx.enviarVistaPrevia = async () => {
      throw new Error("caído");
    };
    for (let m = 15; m <= 59; m++) await w.pasada(`12:${m}`);
    for (let m = 0; m <= 31; m++) await w.pasada(`13:${String(m).padStart(2, "0")}`);
    expect(w.enviados).toHaveLength(0);
  });

  it("aprobada pero pasada la tolerancia: vence en vez de salir tarde", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    await rodarPublicaciones(w.repo, w.fx, T("13:31"));
    expect(w.corridas[0]?.state).toBe("expired");
    expect(w.enviados).toHaveLength(0);
  });

  it("si el contenido no está disponible, la corrida falla con el motivo y no se pide aprobación", async () => {
    const w = mundo(destino());
    w.fuente(async () => {
      throw new FuenteError("sitio_no_responde");
    });
    const r = await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(r.falladas).toBe(1);
    expect(w.corridas[0]?.state).toBe("failed");
    expect(w.previews).toHaveLength(0);
  });

  it("destino pausado o grupo apagado: no se crea nada", async () => {
    const a = mundo(destino({ paused: true }));
    await rodarPublicaciones(a.repo, a.fx, T("12:30"));
    expect(a.corridas).toHaveLength(0);
    const b = mundo(destino({ group: { chatId: "1203@g.us", conversationId: "conv-grupo", enabled: false } }));
    await rodarPublicaciones(b.repo, b.fx, T("12:30"));
    expect(b.corridas).toHaveLength(0);
  });

  it("sin conversación del grupo o sin aprobador, falla antes de enviar nada", async () => {
    const a = mundo(destino({ group: { chatId: "1203@g.us", conversationId: null, enabled: true } }));
    await rodarPublicaciones(a.repo, a.fx, T("12:30"));
    expect(a.corridas[0]?.state).toBe("failed");
    const b = mundo(destino({ aprobador: null }));
    await rodarPublicaciones(b.repo, b.fx, T("12:30"));
    expect(b.corridas[0]?.state).toBe("failed");
    expect(b.previews).toHaveLength(0);
  });

  it("modo automático: sale sin vista previa", async () => {
    const w = mundo(destino({ slots: [slot({ approval_mode: "auto" })] }));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.corridas[0]?.state).toBe("approved");
    expect(w.previews).toHaveLength(0);
    await rodarPublicaciones(w.repo, w.fx, T("13:01"));
    expect(w.enviados).toHaveLength(1);
  });

  it("el tope diario cuenta lo enviado y lo que la persona mandó a mano", async () => {
    const w = mundo(destino({ dailyCap: 5 }), { enviadasHoy: 3, manualesHoy: 2 });
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    await rodarPublicaciones(w.repo, w.fx, T("13:01"));
    expect(w.corridas[0]?.state).toBe("skipped");
    expect(w.enviados).toHaveLength(0);
  });

  it("si el ritmo del número no permite, espera y no pierde la corrida", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    w.ritmo(false);
    await rodarPublicaciones(w.repo, w.fx, T("13:01"));
    expect(w.corridas[0]?.state).toBe("approved");
    w.ritmo(true);
    await rodarPublicaciones(w.repo, w.fx, T("13:02"));
    expect(w.corridas[0]?.state).toBe("sent");
  });

  it("un envío que lanza no se reintenta solo: queda fallado", async () => {
    const w = mundo(destino({ slots: [slot({ approval_mode: "auto" })] }));
    w.fx.enviarAlGrupo = async () => {
      throw new Error("red");
    };
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    const r = await rodarPublicaciones(w.repo, w.fx, T("13:01"));
    expect(r.falladasAlEnviar).toBe(1);
    expect(w.corridas[0]?.state).toBe("failed");
    await rodarPublicaciones(w.repo, w.fx, T("13:02"));
    expect(w.corridas[0]?.state).toBe("failed");
  });

  it("la pieza que no se puede guardar falla la corrida", async () => {
    const w = mundo(destino({ slots: [slot({ content_type: "picks_list", list_ref: null, format: "image" })] }));
    w.fuente(async () => ({
      texto: "x",
      pieza: { url: "https://a/b.png", nombre: "b.png", bytes: 10, mime: "image/png" },
      origen: { lista: null, produto: null },
    }) as never);
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.corridas[0]?.state).toBe("failed");
    expect(w.previews).toHaveLength(0);
  });
});

describe("campañas: encabezado, pie, escalonado y aprobación compartida", () => {
  it("encabezado y pie rodean el contenido en el texto que sale", async () => {
    const w = mundo(destino({ slots: [slot({ header_text: "Lista del día", footer_text: "Pedí por WhatsApp" })] }));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect((w.corridas[0]?.content as { texto: string }).texto).toBe("Lista del día\n\n*Lista Holspace*\nMalbec $12.500\n\nPedí por WhatsApp");
  });

  it("el grupo escalonado sale 5 minutos después: su corrida nace a la hora corrida", async () => {
    const w = mundo(destino({ slots: [slot({ offset_minutes: 5 })] }));
    await rodarPublicaciones(w.repo, w.fx, T("12:19"));
    expect(w.corridas).toHaveLength(0);
    await rodarPublicaciones(w.repo, w.fx, T("12:21"));
    expect(w.corridas[0]?.scheduledFor.toISOString()).toBe("2026-12-14T13:05:00.000Z");
  });

  it("si otro grupo de la campaña ya mandó la vista previa, se reutiliza y no se pide aprobación de nuevo", async () => {
    const w = mundo(destino(), { hermana: "preview-de-otro-grupo" });
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.previews).toHaveLength(0);
    expect(w.corridas[0]).toMatchObject({ state: "awaiting_approval", previewMessageId: "preview-de-otro-grupo" });
  });

  describe("grupo de aprobación", () => {
    const conGrupo = (g: SlotDeDestino["grupo_aprobacion"], aprobador: DestinoActivo["aprobador"] = { contactId: "diego", conversationId: "conv-diego" }) =>
      destino({ slots: [slot({ grupo_aprobacion: g })], aprobador });

    it("lee las respuestas en el grupo de aprobación y no en el chat del aprobador; la primera decide", async () => {
      const w = mundo(conGrupo({ conversationId: "conv-aprob", enabled: true }));
      await rodarPublicaciones(w.repo, w.fx, T("12:30"));
      expect(w.corridas[0]?.state).toBe("awaiting_approval");
      w.respuestas.push("no", "ok");
      await rodarPublicaciones(w.repo, w.fx, T("12:40"));
      expect(w.leidas.at(-1)).toBe("conv-aprob");
      expect(w.corridas[0]?.state).toBe("rejected");
      expect(w.enviados).toHaveLength(0);
    });

    it("aprobada en el grupo, publica; funciona aunque la organización no tenga aprobador", async () => {
      const w = mundo(conGrupo({ conversationId: "conv-aprob", enabled: true }, null));
      await rodarPublicaciones(w.repo, w.fx, T("12:30"));
      w.respuestas.push("ok");
      await rodarPublicaciones(w.repo, w.fx, T("12:45"));
      await rodarPublicaciones(w.repo, w.fx, T("13:00"));
      expect(w.corridas[0]?.state).toBe("sent");
      expect(w.enviados).toEqual(["run-1"]);
    });

    it("si el grupo de aprobación se apagó, no manda nada ni cae al chat del aprobador", async () => {
      const w = mundo(conGrupo({ conversationId: "conv-aprob", enabled: false }));
      await rodarPublicaciones(w.repo, w.fx, T("12:30"));
      expect(w.corridas[0]?.state).toBe("failed");
      expect(w.previews).toHaveLength(0);
    });
  });
});

describe("aviso en la conversación de aprobación al decidir", () => {
  it("con el OK avisa una sola vez qué se publica, dónde y a qué hora", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.avisos).toHaveLength(0);
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    await rodarPublicaciones(w.repo, w.fx, T("12:41"));
    expect(w.avisos).toEqual([
      { corrida: "run-1", decision: "aprobar", texto: "✅ Aprobada: «Lista Importados · Texto» se publica hoy a las 10:00 en el grupo Holspace." },
    ]);
  });

  it("con el NO avisa que no se publica", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("no");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    expect(w.avisos).toEqual([
      { corrida: "run-1", decision: "rechazar", texto: "❌ Rechazada: «Lista Importados · Texto» no se publica hoy a las 10:00 en el grupo Holspace." },
    ]);
  });

  it("una respuesta que no decide no avisa nada", async () => {
    const w = mundo(destino());
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("después lo miro");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    expect(w.avisos).toHaveLength(0);
  });

  it("si el aviso no sale, la publicación aprobada sale igual", async () => {
    const w = mundo(destino());
    w.avisoFalla(true);
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    expect(w.corridas[0]?.state).toBe("approved");
    await rodarPublicaciones(w.repo, w.fx, T("13:00"));
    expect(w.enviados).toEqual(["run-1"]);
  });

  it("el propio aviso, que cita la vista previa, nunca se lee como un OK o un NO", () => {
    const grupos = [{ nombre: "Holspace", hora: T("13:00") }, { nombre: "Grupo B", hora: T("13:05") }];
    for (const n of [1, 2]) {
      expect(interpretarRespuesta(textoDelAviso("aprobar", "Lista", grupos.slice(0, n), TZ))).toBe("otra");
      expect(interpretarRespuesta(textoDelAviso("rechazar", "Lista", grupos.slice(0, n), TZ))).toBe("otra");
    }
  });

  describe("varios grupos en la campaña", () => {
    const grupo = (id: string, nombre: string, o: Partial<SlotDeDestino> = {}, d: Partial<DestinoActivo> = {}) =>
      destino({ id, name: nombre, slots: [slot(o)], ...d });
    const corrida: CorridaFila = {
      id: "run-1", organizationId: ORG, destinationId: "a", slotId: "slot-1", localDate: "2026-12-14",
      scheduledFor: T("13:00"), state: "awaiting_approval", content: null, previewMessageId: "p-1",
    };

    it("lista cada grupo con su hora escalonada; deja afuera el pausado, el apagado y el de otra lista", () => {
      const destinos = [
        grupo("c", "Grupo C", { offset_minutes: 10 }),
        grupo("a", "Holspace"),
        grupo("b", "Grupo B", { offset_minutes: 5 }),
        grupo("d", "Pausado", { offset_minutes: 15 }, { paused: true }),
        grupo("e", "Apagado", { offset_minutes: 20 }, { group: { chatId: "x@g.us", conversationId: "conv-x", enabled: false } }),
        grupo("f", "Otra lista", { list_ref: "9" }),
        grupo("g", "Otra campaña", { id: "slot-2" }),
      ];
      const grupos = gruposDeLaVistaPrevia(destinos, slot(), corrida);
      expect(textoDelAviso("aprobar", "Lista Importados", grupos, TZ)).toBe(
        "✅ Aprobada: «Lista Importados» se publica hoy en 3 grupos:\n• Holspace, 10:00\n• Grupo B, 10:05\n• Grupo C, 10:10",
      );
      expect(textoDelAviso("rechazar", "Lista Importados", grupos, TZ)).toBe("❌ Rechazada: «Lista Importados» no se publica hoy en ninguno de sus 3 grupos.");
    });

    it("fuera de las listas de precios, todos los grupos del horario comparten la vista previa", () => {
      const s = (o: Partial<SlotDeDestino> = {}) => ({ content_type: "product_n" as const, product_index: 3, ...o });
      const destinos = [grupo("a", "Holspace", s({ list_ref: null })), grupo("b", "Grupo B", s({ list_ref: "otra", offset_minutes: 5 }))];
      const grupos = gruposDeLaVistaPrevia(destinos, slot(s({ list_ref: null })), corrida);
      expect(grupos.map((g) => g.nombre)).toEqual(["Holspace", "Grupo B"]);
    });
  });
});

describe("pausa de la marca (los lunes, hasta confirmar las listas) y hora límite del grupo", () => {
  // T() es el lunes 14/12/2026 en UTC; el horario del slot es 10:00 de Buenos Aires = 13:00 UTC.
  const conMarca = (marca: SlotDeDestino["marca"], o: Partial<DestinoActivo> = {}) => destino({ slots: [slot({ marca })], ...o });
  const lunesSinRetomar = { paused: false, weeklyPause: true, resumedAt: new Date("2026-12-11T18:00:00Z") };

  it("la pausa de los lunes ya no frena: solo se frena si alguien toca «Frenar» (14/12/2026)", async () => {
    const w = mundo(conMarca(lunesSinRetomar));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.previews).toHaveLength(1);
    const f = mundo(conMarca({ ...lunesSinRetomar, paused: true }));
    await rodarPublicaciones(f.repo, f.fx, T("12:30"));
    await rodarPublicaciones(f.repo, f.fx, T("13:10"));
    expect(f.corridas).toHaveLength(0);
  });

  it("retomada antes de la hora, el horario sale normal", async () => {
    const w = mundo(conMarca({ ...lunesSinRetomar, resumedAt: T("12:00") }));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    await rodarPublicaciones(w.repo, w.fx, T("13:00"));
    expect(w.enviados).toEqual(["run-1"]);
  });

  it("retomada después de la hora, ese horario no sale tarde", async () => {
    const w = mundo(conMarca({ ...lunesSinRetomar, paused: true }));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    (w.repo as unknown as { destinos: () => Promise<DestinoActivo[]> }).destinos = async () => [conMarca({ ...lunesSinRetomar, resumedAt: T("13:05") })];
    await rodarPublicaciones(w.repo, w.fx, T("13:10"));
    expect(w.corridas).toHaveLength(0);
    expect(w.enviados).toHaveLength(0);
  });

  it("pausada con la publicación ya aprobada: espera, y si llega la hora en pausa, vence y no sale", async () => {
    const marca = { paused: false, weeklyPause: false, resumedAt: null as Date | null };
    const d = conMarca(marca);
    const w = mundo(d);
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    expect(w.corridas[0]?.state).toBe("approved");
    d.slots[0]!.marca = { ...marca, paused: true };
    await rodarPublicaciones(w.repo, w.fx, T("12:50"));
    expect(w.corridas[0]?.state).toBe("approved");
    await rodarPublicaciones(w.repo, w.fx, T("13:00"));
    expect(w.corridas[0]?.state).toBe("expired");
    d.slots[0]!.marca = { paused: false, weeklyPause: false, resumedAt: T("13:02") };
    await rodarPublicaciones(w.repo, w.fx, T("13:05"));
    expect(w.enviados).toHaveLength(0);
  });

  it("un horario que cae después de la hora límite del grupo ni se prepara", async () => {
    const w = mundo(destino({ sendUntil: "10:00" }));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    expect(w.corridas).toHaveLength(0);
    const v = mundo(destino({ sendUntil: "10:01" }));
    await rodarPublicaciones(v.repo, v.fx, T("12:30"));
    expect(v.corridas).toHaveLength(1);
  });

  it("aprobada pero demorada hasta la hora límite: se saltea, no sale", async () => {
    const w = mundo(destino({ sendUntil: "10:05" }));
    await rodarPublicaciones(w.repo, w.fx, T("12:30"));
    w.respuestas.push("ok");
    await rodarPublicaciones(w.repo, w.fx, T("12:40"));
    w.ritmo(false);
    await rodarPublicaciones(w.repo, w.fx, T("13:01"));
    w.ritmo(true);
    await rodarPublicaciones(w.repo, w.fx, T("13:05"));
    expect(w.corridas[0]?.state).toBe("skipped");
    expect(w.enviados).toHaveLength(0);
  });
});

describe("tres intentos, sin repetidos y siempre con un final (doc de producto 13)", () => {
  const auto = () => mundo(destino({ slots: [slot({ approval_mode: "auto" })] }));
  const minutos = async (w: ReturnType<typeof mundo>, desde: number, hasta: number) => {
    for (let m = desde; m <= hasta; m++) await w.pasada(`13:${String(m).padStart(2, "0")}`);
  };

  it("el corte del 14/12 19:30: falla el primero, sale en el segundo a los 3 minutos, una sola vez", async () => {
    const w = auto();
    w.falla("fallo");
    await w.pasada("12:30");
    await minutos(w, 0, 2);
    expect(w.intentos).toHaveLength(1);
    await minutos(w, 3, 25);
    expect(w.intentos).toHaveLength(2);
    expect(w.enviados).toHaveLength(1);
    expect(w.corridas[0]?.state).toBe("sent");
    expect(w.fallas).toHaveLength(0);
  });

  it("falla siempre: tres intentos (0, 3 y 10 minutos), se corta y avisa una sola vez", async () => {
    const w = auto();
    w.falla("fallo", "fallo", "fallo", "salio");
    await w.pasada("12:30");
    await minutos(w, 0, 29);
    expect(w.intentos.map((i) => i.cuando.getUTCMinutes())).toEqual([0, 3, 10]);
    expect(w.enviados).toHaveLength(0);
    expect(w.corridas[0]?.state).toBe("failed");
    expect(w.motivo("run-1")).toBe("tres_intentos");
    expect(w.fallas).toHaveLength(1);
    expect(w.fallas[0]!.texto).toContain("salió en 0 de 1 grupo");
  });

  it("sin respuesta de WhatsApp no se repite: queda sin confirmar", async () => {
    const w = auto();
    w.falla("incierto");
    await w.pasada("12:30");
    await minutos(w, 0, 15);
    expect(w.intentos).toHaveLength(1);
    expect(w.motivo("run-1")).toBe("sin_confirmar");
  });

  it("contestó error pero el mensaje apareció en el grupo: es «salió» y no se repite", async () => {
    const w = auto();
    w.falla("fallo");
    await w.pasada("12:30");
    await w.pasada("13:00");
    w.intentos.push({ clave: "run-1", messageId: "copia", cuando: T("13:00"), resultado: "salio", detalle: null });
    await minutos(w, 1, 12);
    expect(w.enviados).toHaveLength(0);
    expect(w.intentos).toHaveLength(2);
    expect(w.corridas[0]?.state).toBe("sent");
  });

  it("desconectado 15 minutos: no gasta intentos y al volver sale uno solo", async () => {
    const w = auto();
    await w.pasada("12:30");
    w.ritmo(false);
    await minutos(w, 0, 15);
    expect(w.intentos).toHaveLength(0);
    w.ritmo(true);
    await minutos(w, 16, 25);
    expect(w.enviados).toHaveLength(1);
  });

  it("desconectado más de 30 minutos: no sale tarde y avisa una vez", async () => {
    const w = auto();
    await w.pasada("12:30");
    w.ritmo(false);
    await minutos(w, 0, 31);
    w.ritmo(true);
    await minutos(w, 32, 40);
    expect(w.enviados).toHaveLength(0);
    expect(w.corridas[0]?.state).toBe("expired");
    expect(w.fallas).toHaveLength(1);
  });

  it("reinicio en medio del envío: no queda trabada ni se repite", async () => {
    const w = auto();
    await w.pasada("12:30");
    await w.pasada("12:59");
    w.corridas[0]!.state = "sending";
    w.intentos.push({ clave: "run-1", messageId: "m", cuando: T("13:00"), resultado: "incierto", detalle: null });
    await minutos(w, 1, 12);
    expect(w.corridas[0]?.state).toBe("failed");
    expect(w.motivo("run-1")).toBe("sin_confirmar");
    expect(w.enviados).toHaveLength(0);
  });

  it("el OK del 14/12 18:59, 29 minutos tarde: sale en la misma pasada y el aviso dice «ahora»", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    w.respuestas.push("Ok");
    await w.pasada("13:29");
    expect(w.enviados).toHaveLength(1);
    expect(w.avisos[0]!.texto).toContain("se publica ahora");
  });

  it("sin respuesta: un solo recordatorio, desde 15 minutos antes", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    await w.pasada("12:40");
    expect(w.recordatorios).toHaveLength(0);
    await w.pasada("12:46");
    await w.pasada("12:50");
    expect(w.recordatorios).toHaveLength(1);
  });

  it("la vista previa que falla también tiene tres intentos y después se corta", async () => {
    const w = mundo(destino());
    let n = 0;
    w.fx.enviarVistaPrevia = async (_d, _c, _co, _r, _s, _n, lote) => {
      n++;
      w.intentos.push({ clave: lote, messageId: `p${n}`, cuando: new Date(T("12:20").getTime() + [0, 3, 10][n - 1]! * 60_000), resultado: "fallo", detalle: null });
      throw new Error("caído");
    };
    for (let m = 20; m <= 45; m++) await w.pasada(`12:${m}`);
    expect(n).toBe(3);
    expect(w.motivo("run-1")).toBe("vista_previa_no_enviada");
  });

  it("solo el rechazo explícito se puede repetir", () => {
    const m = (o: object) => clasificarMensaje({ status: "failed", external_id: null, error_code: "canal_error", error_message: null, ...o });
    expect(m({ error_message: "canal_500" })).toBe("fallo");
    expect(m({ error_message: "canal_timeout: no respondió" })).toBe("incierto");
    expect(m({ error_message: "fetch failed" })).toBe("incierto");
    expect(m({ status: "sent", external_id: "3EB0" })).toBe("salio");
  });
});

describe("«Enviar ahora» (doc de producto 13)", () => {
  const pedir = (w: ReturnType<typeof mundo>, hhmm: string) => Object.assign(w.corridas[0]!, { state: "approved", motivo: motivoManual(T(hhmm)) });

  it("después de tres fallas sale con un intento más, horas más tarde", async () => {
    const w = mundo(destino({ slots: [slot({ approval_mode: "auto" })] }));
    w.falla("fallo", "fallo", "fallo");
    await w.pasada("12:30");
    for (let m = 0; m <= 12; m++) await w.pasada(`13:${String(m).padStart(2, "0")}`);
    expect(w.corridas[0]?.state).toBe("failed");
    pedir(w, "16:00");
    await w.pasada("16:00");
    expect(w.enviados).toHaveLength(1);
    expect(w.corridas[0]?.state).toBe("sent");
  });

  it("si vuelve a fallar se corta en ese único intento", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    await w.pasada("13:31");
    expect(w.corridas[0]?.state).toBe("expired");
    w.falla("fallo");
    pedir(w, "16:00");
    for (let m = 0; m <= 15; m++) await w.pasada(`16:${String(m).padStart(2, "0")}`);
    expect(w.intentos).toHaveLength(1);
    expect(w.motivo("run-1")).toBe("envio_manual_fallo");
  });

  it("espera su turno y después no sale pasados 30 minutos", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    await w.pasada("13:31");
    pedir(w, "16:06");
    await w.pasada("16:03");
    expect(w.intentos).toHaveLength(0);
    w.ritmo(false);
    await w.pasada("16:06");
    await w.pasada("16:37");
    expect(w.corridas[0]?.state).toBe("expired");
  });

  it("sin respuesta sobre el final del margen: queda sin confirmar, nunca como fallada", async () => {
    const w = mundo(destino());
    await w.pasada("12:30");
    w.respuestas.push("ok");
    w.falla("incierto");
    await w.pasada("13:29");
    await w.pasada("13:31");
    await w.pasada("13:33");
    expect(w.motivo("run-1")).toBe("sin_confirmar");
    expect(w.intentos).toHaveLength(1);
  });
});
