/**
 * A APROVAÇÃO POR WHATSAPP: o que conta como "sim" e "não", e a qual publicação responde.
 *
 * Regra de segurança: na dúvida, NÃO se publica. Só vale uma resposta que (1) venha do chat
 * do aprovador, (2) CITE a pré-visualização de uma corrida aberta, e (3) seja exatamente uma
 * das palavras abaixo. Qualquer outro texto não muda nada.
 */

export type RespostaDeAprovacao = "aprobar" | "rechazar" | "otra";

const APROVAM = new Set(["ok", "okay", "oka", "si", "dale", "aprobado", "aprobada", "aprobar", "listo", "publicar", "👍"]);
const REJEITAM = new Set(["no", "rechazo", "rechazado", "rechazada", "rechazar", "cancelar", "cancelado", "no publicar", "👎"]);

function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[.,;:!¡?¿"'()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function interpretarRespuesta(texto: string | null | undefined): RespostaDeAprovacao {
  if (!texto) return "otra";
  const t = normalizar(texto);
  if (APROVAM.has(t)) return "aprobar";
  if (REJEITAM.has(t)) return "rechazar";
  // Varias palabras, todas del mismo lado ("ok dale", "sí listo"): vale. Cualquier otra palabra,
  // o un lado mezclado ("no ok"), no cambia nada. "publicar" solo vale como respuesta entera.
  const palabras = t.split(" ");
  if (palabras.length > 1) {
    if (palabras.every((w) => w !== "publicar" && APROVAM.has(w))) return "aprobar";
    if (palabras.every((w) => w !== "publicar" && REJEITAM.has(w))) return "rechazar";
  }
  return "otra";
}

export interface CorridaAberta {
  id: string;
  state: string;
  preview_message_id: string | null;
}

/**
 * A corrida a que a resposta se refere: a que está esperando aprovação e cuja pré-visualização
 * é a mensagem citada. Sem cita, ou citando outra coisa, não há corrida (`null`).
 */
export function corridaCitada(mensajeCitadoId: string | null | undefined, abiertas: readonly CorridaAberta[]): CorridaAberta | null {
  if (!mensajeCitadoId) return null;
  return abiertas.find((c) => c.state === "awaiting_approval" && c.preview_message_id === mensajeCitadoId) ?? null;
}
