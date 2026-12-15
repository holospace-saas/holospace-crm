/**
 * AS REGRAS DE ENVIO: dado o estado, publica agora ou não — e por quê.
 *
 * Puro e com relógio injetado. É a ÚLTIMA verificação antes do envio e roda de novo a cada
 * tique: o que estava certo no preparo pode ter mudado (grupo desligado, pausa, tope).
 *
 * `terminal = true` quer dizer que a corrida não deve ser tentada de novo (vence ou é pulada);
 * `false`, que pode voltar a ser avaliada no próximo tique.
 */
import { horaNoFuso } from "@/lib/campanhas/relogio";
import { minutosLocales } from "./calendario";

export type MotivoDeNaoEnviar =
  | "funcion_apagada"
  | "destino_pausado"
  | "grupo_desligado"
  | "corrida_nao_aprovada"
  | "ainda_nao_e_hora"
  | "corrida_vencida"
  | "fora_da_janela"
  | "tope_diario"
  | "fora_do_horario_do_grupo";

export type DecisaoDeEnvio =
  | { enviar: true }
  | { enviar: false; motivo: MotivoDeNaoEnviar; terminal: boolean };

export interface EntradaDeEnvio {
  now: Date;
  run: { state: string; scheduledFor: Date };
  /** `sendUntilMin`: minutos locais depois dos quais o grupo não recebe nada (`null` = sem limite). */
  destino: { paused: boolean; dailyCap: number; timezone: string; sendUntilMin?: number | null };
  /** `organizations.settings.publicaciones.enabled === true`. */
  funcionAtiva: boolean;
  /** O grupo continua ligado em Conexões › Grupos. */
  grupoLigado: boolean;
  /** Publicações já enviadas hoje a este destino. */
  enviadasHoje: number;
  /** Mensagens que a própria pessoa mandou à mão hoje a este grupo (contam para o tope). */
  manuaisHoje: number;
  /** Janela de horas locais em que se pode publicar (`desde` incluída, `ate` excluída). */
  janela: { desde: number; ate: number };
  /** Quanto depois da hora uma corrida aprovada ainda pode sair; passado isso, vence. */
  toleranciaMin: number;
}

export function decidirEnvio(e: EntradaDeEnvio): DecisaoDeEnvio {
  const nao = (motivo: MotivoDeNaoEnviar, terminal: boolean): DecisaoDeEnvio => ({ enviar: false, motivo, terminal });

  if (e.run.state !== "approved") return nao("corrida_nao_aprovada", false);
  if (!e.funcionAtiva) return nao("funcion_apagada", false);
  if (e.destino.paused) return nao("destino_pausado", false);
  if (!e.grupoLigado) return nao("grupo_desligado", false);

  const diff = e.now.getTime() - e.run.scheduledFor.getTime();
  if (diff < 0) return nao("ainda_nao_e_hora", false);
  // Uma lista de preços das 10h publicada às 21h engana quem a lê: vence em vez de sair tarde.
  if (diff > e.toleranciaMin * 60_000) return nao("corrida_vencida", true);

  // A regra do grupo ("nada depois das 20") vale mesmo para o que foi aprovado: passou, não sai hoje.
  if (e.destino.sendUntilMin != null && minutosLocales(e.now, e.destino.timezone) >= e.destino.sendUntilMin) {
    return nao("fora_do_horario_do_grupo", true);
  }

  const hora = horaNoFuso(e.now, e.destino.timezone);
  if (hora < e.janela.desde || hora >= e.janela.ate) return nao("fora_da_janela", false);

  if (e.enviadasHoje + e.manuaisHoje >= e.destino.dailyCap) return nao("tope_diario", true);

  return { enviar: true };
}

/** A pausa de uma marca (a fonte de onde saem as listas e as peças). */
export interface PausaDeMarca {
  paused: boolean;
  /** Toda segunda 00:00 (local) a marca entra em pausa sozinha, até alguém retomar. */
  weeklyPause: boolean;
  /** Quando retomaram pela última vez. */
  resumedAt: Date | null;
}

/**
 * A marca está esperando: pausa manual, ou a de toda segunda sem ninguém ter retomado desde a
 * segunda 00:00. Enquanto espera, nada dela é preparado nem sai, em nenhum grupo.
 */
export function marcaEnPausa(p: PausaDeMarca | null, now: Date, timezone: string): boolean {
  // Desde el 14/12/2026 (pedido de Javi) una marca SOLO se frena si una persona toca «Frenar»: la
  // pausa automática de cada lunes ya no frena nada, aunque la columna siga encendida. Doc de producto 13.
  void now;
  void timezone;
  return !!p?.paused;
}

/** O que estava marcado para antes de retomarem ficou na pausa: não sai tarde. */
export function quedoEnLaPausa(p: PausaDeMarca | null, scheduledFor: Date): boolean {
  return !!p?.resumedAt && scheduledFor.getTime() <= p.resumedAt.getTime();
}
