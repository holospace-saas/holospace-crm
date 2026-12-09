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

export type MotivoDeNaoEnviar =
  | "funcion_apagada"
  | "destino_pausado"
  | "grupo_desligado"
  | "corrida_nao_aprovada"
  | "ainda_nao_e_hora"
  | "corrida_vencida"
  | "fora_da_janela"
  | "tope_diario";

export type DecisaoDeEnvio =
  | { enviar: true }
  | { enviar: false; motivo: MotivoDeNaoEnviar; terminal: boolean };

export interface EntradaDeEnvio {
  now: Date;
  run: { state: string; scheduledFor: Date };
  destino: { paused: boolean; dailyCap: number; timezone: string };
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

  const hora = horaNoFuso(e.now, e.destino.timezone);
  if (hora < e.janela.desde || hora >= e.janela.ate) return nao("fora_da_janela", false);

  if (e.enviadasHoje + e.manuaisHoje >= e.destino.dailyCap) return nao("tope_diario", true);

  return { enviar: true };
}
