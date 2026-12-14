import { describe, expect, it } from "vitest";

import { corridaCitada, interpretarRespuesta } from "./aprobacion";
import { corridasDoDia, diaSemanaIso, fechaLocalDe, instanteDoSlot, minutosDoDia } from "./calendario";
import { conteudoDePublicacaoSchema, lerConteudo } from "./contenido";
import { decidirEnvio, marcaEnPausa, quedoEnLaPausa, type EntradaDeEnvio } from "./reglas";

const TZ = "America/Argentina/Buenos_Aires";

describe("calendario da grade", () => {
  it("o dia da semana ISO sai da data local (14/12/2026 é segunda; 13/12/2026, domingo)", () => {
    expect(diaSemanaIso({ y: 2026, mo: 12, d: 14 })).toBe(1);
    expect(diaSemanaIso({ y: 2026, mo: 12, d: 13 })).toBe(7);
  });

  it("10:00 em Buenos Aires é 13:00 UTC", () => {
    const i = instanteDoSlot({ y: 2026, mo: 12, d: 14 }, "10:00:00", TZ);
    expect(i?.toISOString()).toBe("2026-12-14T13:00:00.000Z");
  });

  it("respeita os minutos (15:30) e recusa hora inválida", () => {
    expect(instanteDoSlot({ y: 2026, mo: 12, d: 14 }, "15:30", TZ)?.toISOString()).toBe("2026-12-14T18:30:00.000Z");
    expect(minutosDoDia("25:00")).toBeNull();
    expect(minutosDoDia("abc")).toBeNull();
    expect(instanteDoSlot({ y: 2026, mo: 12, d: 14 }, "99:99", TZ)).toBeNull();
  });

  it("a data local de um instante usa o fuso (02:00 UTC de terça ainda é segunda à noite em Buenos Aires)", () => {
    expect(fechaLocalDe(new Date("2026-12-15T02:00:00Z"), TZ)).toEqual({ y: 2026, mo: 12, d: 14 });
  });

  it("devolve só os slots do dia, ligados, em ordem de horário", () => {
    const slots = [
      { id: "tarde", weekday: 1, local_time: "19:00", enabled: true },
      { id: "manha", weekday: 1, local_time: "10:00", enabled: true },
      { id: "outro-dia", weekday: 2, local_time: "10:00", enabled: true },
      { id: "desligado", weekday: 1, local_time: "12:00", enabled: false },
    ];
    const r = corridasDoDia(slots, { y: 2026, mo: 12, d: 14 }, TZ);
    expect(r.map((c) => c.slotId)).toEqual(["manha", "tarde"]);
    expect(r[0]?.localDate).toBe("2026-12-14");
  });
});

describe("conteúdo da publicação", () => {
  const base = { version: 1, preparado_em: "2026-12-14T12:15:00.000Z" } as const;
  const arquivo = { storage_path: "org/conv/a.jpg", mime: "image/jpeg", nome: "a.jpg", bytes: 1000 };

  it("texto precisa de texto e não leva arquivos", () => {
    expect(conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "price_list_general", formato: "text", texto: "" }).success).toBe(false);
    expect(
      conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "price_list_general", formato: "text", texto: "Lista", arquivos: [arquivo] }).success,
    ).toBe(false);
    expect(conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "price_list_general", formato: "text", texto: "Lista" }).success).toBe(true);
  });

  it("imagem e reel precisam de arquivo do tipo certo", () => {
    expect(conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "picks_list", formato: "image" }).success).toBe(false);
    expect(conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "picks_list", formato: "image", arquivos: [arquivo] }).success).toBe(true);
    expect(conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "product_n", formato: "reel", arquivos: [arquivo] }).success).toBe(false);
  });

  it("campo desconhecido é recusado e lixo lido do banco vira null", () => {
    expect(conteudoDePublicacaoSchema.safeParse({ ...base, tipo: "picks_list", formato: "text", texto: "x", extra: 1 }).success).toBe(false);
    expect(lerConteudo({ qualquer: "coisa" })).toBeNull();
    expect(lerConteudo(null)).toBeNull();
  });
});

describe("aprovação por resposta", () => {
  it("só as palavras exatas contam", () => {
    for (const t of ["ok", "OK", " Ok. ", "Sí", "dale!", "👍", "Aprobado"]) expect(interpretarRespuesta(t)).toBe("aprobar");
    for (const t of ["no", "NO", "No publicar", "Rechazar", "👎"]) expect(interpretarRespuesta(t)).toBe("rechazar");
  });

  it("varias palabras del mismo lado valen; mezcladas o con otras palabras, no", () => {
    for (const t of ["Ok, dale", "sí listo", "dale ok!", "ok ok"]) expect(interpretarRespuesta(t)).toBe("aprobar");
    for (const t of ["no, cancelar", "no no"]) expect(interpretarRespuesta(t)).toBe("rechazar");
    for (const t of ["no ok", "ok publicar", "ok no", "dale pero mañana", "si no"]) expect(interpretarRespuesta(t)).toBe("otra");
  });

  it("qualquer outro texto não decide nada", () => {
    for (const t of ["ok gracias", "no sé", "cambiá el precio", "", "  ", "okok", "si pero mañana"]) expect(interpretarRespuesta(t)).toBe("otra");
    expect(interpretarRespuesta(null)).toBe("otra");
    expect(interpretarRespuesta(undefined)).toBe("otra");
  });

  it("a resposta só vale se citar a pré-visualização de uma corrida que espera aprovação", () => {
    const abertas = [
      { id: "r1", state: "awaiting_approval", preview_message_id: "m1" },
      { id: "r2", state: "awaiting_approval", preview_message_id: "m2" },
      { id: "r3", state: "approved", preview_message_id: "m3" },
    ];
    expect(corridaCitada("m2", abertas)?.id).toBe("r2");
    expect(corridaCitada("m3", abertas)).toBeNull();
    expect(corridaCitada("zzz", abertas)).toBeNull();
    expect(corridaCitada(null, abertas)).toBeNull();
  });
});

describe("regras de envio", () => {
  const agora = new Date("2026-12-14T13:05:00Z"); // 10:05 em Buenos Aires
  const base: EntradaDeEnvio = {
    now: agora,
    run: { state: "approved", scheduledFor: new Date("2026-12-14T13:00:00Z") },
    destino: { paused: false, dailyCap: 5, timezone: TZ },
    funcionAtiva: true,
    grupoLigado: true,
    enviadasHoje: 0,
    manuaisHoje: 0,
    janela: { desde: 8, ate: 22 },
    toleranciaMin: 30,
  };

  it("publica quando está tudo em ordem", () => {
    expect(decidirEnvio(base)).toEqual({ enviar: true });
  });

  it("não publica o que não foi aprovado", () => {
    for (const state of ["awaiting_approval", "rejected", "expired", "preparing", "sent"]) {
      expect(decidirEnvio({ ...base, run: { ...base.run, state } })).toMatchObject({ enviar: false, motivo: "corrida_nao_aprovada" });
    }
  });

  it("função apagada, destino pausado e grupo desligado seguram, sem vencer a corrida", () => {
    expect(decidirEnvio({ ...base, funcionAtiva: false })).toEqual({ enviar: false, motivo: "funcion_apagada", terminal: false });
    expect(decidirEnvio({ ...base, destino: { ...base.destino, paused: true } })).toEqual({ enviar: false, motivo: "destino_pausado", terminal: false });
    expect(decidirEnvio({ ...base, grupoLigado: false })).toEqual({ enviar: false, motivo: "grupo_desligado", terminal: false });
  });

  it("antes da hora espera; passada a tolerância, vence", () => {
    expect(decidirEnvio({ ...base, now: new Date("2026-12-14T12:59:00Z") })).toEqual({ enviar: false, motivo: "ainda_nao_e_hora", terminal: false });
    expect(decidirEnvio({ ...base, now: new Date("2026-12-14T13:31:00Z") })).toEqual({ enviar: false, motivo: "corrida_vencida", terminal: true });
    expect(decidirEnvio({ ...base, now: new Date("2026-12-14T13:30:00Z") })).toEqual({ enviar: true });
  });

  it("fora da janela horária local não publica", () => {
    const run = { state: "approved", scheduledFor: new Date("2026-12-14T09:00:00Z") }; // 06:00 local
    expect(decidirEnvio({ ...base, run, now: new Date("2026-12-14T09:01:00Z") })).toEqual({ enviar: false, motivo: "fora_da_janela", terminal: false });
  });

  it("o tope diário conta as publicações e o que a pessoa mandou à mão", () => {
    expect(decidirEnvio({ ...base, enviadasHoje: 3, manuaisHoje: 1 })).toEqual({ enviar: true });
    expect(decidirEnvio({ ...base, enviadasHoje: 3, manuaisHoje: 2 })).toEqual({ enviar: false, motivo: "tope_diario", terminal: true });
  });
});

describe("pausa de la marca y hora límite del grupo", () => {
  const BA = (iso: string) => new Date(`${iso}-03:00`); // hora de Buenos Aires
  const semanal = (resumedAt: Date | null) => ({ paused: false, weeklyPause: true, resumedAt });

  it("la pausa de cada lunes arranca el lunes 00:00 local y no el domingo", () => {
    const retomadaElViernes = semanal(BA("2026-12-11T15:00:00"));
    expect(marcaEnPausa(retomadaElViernes, BA("2026-12-13T23:59:00"), TZ)).toBe(false); // domingo
    expect(marcaEnPausa(retomadaElViernes, BA("2026-12-14T00:00:00"), TZ)).toBe(true); // lunes
    expect(marcaEnPausa(retomadaElViernes, BA("2026-12-15T10:00:00"), TZ)).toBe(true); // sigue hasta que alguien retome
  });

  it("retomar el lunes destraba toda la semana; sin pausa semanal ni manual, nunca frena", () => {
    expect(marcaEnPausa(semanal(BA("2026-12-14T14:00:00")), BA("2026-12-14T14:01:00"), TZ)).toBe(false);
    expect(marcaEnPausa(semanal(BA("2026-12-14T14:00:00")), BA("2026-12-20T19:00:00"), TZ)).toBe(false);
    expect(marcaEnPausa(semanal(null), BA("2026-12-16T10:00:00"), TZ)).toBe(true); // recién encendida: arranca frenada
    expect(marcaEnPausa({ paused: false, weeklyPause: false, resumedAt: null }, BA("2026-12-14T10:00:00"), TZ)).toBe(false);
    expect(marcaEnPausa({ paused: true, weeklyPause: false, resumedAt: null }, BA("2026-12-16T10:00:00"), TZ)).toBe(true);
    expect(marcaEnPausa(null, BA("2026-12-14T10:00:00"), TZ)).toBe(false);
  });

  it("lo que estaba marcado para antes de retomar quedó en la pausa", () => {
    const p = semanal(BA("2026-12-14T14:00:00"));
    expect(quedoEnLaPausa(p, BA("2026-12-14T11:00:00"))).toBe(true);
    expect(quedoEnLaPausa(p, BA("2026-12-14T15:00:00"))).toBe(false);
    expect(quedoEnLaPausa(semanal(null), BA("2026-12-14T11:00:00"))).toBe(false);
  });

  it("después de la hora límite del grupo no sale, aunque esté aprobada y dentro de la tolerancia", () => {
    const run = { state: "approved", scheduledFor: BA("2026-12-14T19:54:00") };
    const base: EntradaDeEnvio = {
      now: BA("2026-12-14T19:59:00"),
      run,
      destino: { paused: false, dailyCap: 6, timezone: TZ, sendUntilMin: 20 * 60 },
      funcionAtiva: true,
      grupoLigado: true,
      enviadasHoje: 0,
      manuaisHoje: 0,
      janela: { desde: 7, ate: 22 },
      toleranciaMin: 30,
    };
    expect(decidirEnvio(base)).toEqual({ enviar: true });
    expect(decidirEnvio({ ...base, now: BA("2026-12-14T20:00:00") })).toEqual({ enviar: false, motivo: "fora_do_horario_do_grupo", terminal: true });
    expect(decidirEnvio({ ...base, now: BA("2026-12-14T20:10:00"), destino: { ...base.destino, sendUntilMin: null } })).toEqual({ enviar: true });
  });
});
