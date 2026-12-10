/**
 * A FOTO DO CONTEÚDO de uma publicação (`publication_runs.content`).
 *
 * Quem aprova vê exatamente isto, e é isto que sai no grupo: se o site mudar depois do
 * preparo, a publicação não muda. Um schema ÚNICO — nenhuma tela nem worker lê o jsonb por
 * caminho cru (anti-pattern 6 da doutrina).
 *
 * Regras que o schema impõe, para que um conteúdo malformado nunca chegue ao envio:
 *   - texto: precisa de texto;
 *   - imagem e reel: precisam de ao menos um arquivo, e o texto vira legenda (opcional);
 *   - o caminho de cada arquivo é o do Storage da conversa do grupo.
 */
import { z } from "zod";

export const TIPOS_DE_CONTEUDO = ["price_list_general", "picks_list", "product_n"] as const;
export const FORMATOS = ["text", "image", "reel"] as const;

/**
 * Límite del cuerpo de un mensaje de texto. WhatsApp admite hasta 65.536 caracteres; las listas de
 * precios reales de Póke llegan a 8.300 (Importados), así que 4.096 las rechazaba.
 */
export const LIMITE_DE_TEXTO = 60_000;
/** Limite da legenda de uma imagem ou vídeo. */
export const LIMITE_DE_LEGENDA = 1024;

const arquivoSchema = z
  .object({
    storage_path: z.string().min(1).max(500),
    mime: z.string().regex(/^(image|video)\/[a-z0-9.+-]+$/i),
    nome: z.string().min(1).max(200),
    bytes: z.number().int().positive().max(64 * 1024 * 1024),
  })
  .strict();

export const conteudoDePublicacaoSchema = z
  .object({
    version: z.literal(1),
    tipo: z.enum(TIPOS_DE_CONTEUDO),
    formato: z.enum(FORMATOS),
    /** Texto da mensagem (formato texto) ou legenda (imagem e reel). */
    texto: z.string().max(LIMITE_DE_TEXTO).default(""),
    arquivos: z.array(arquivoSchema).max(10).default([]),
    /** De onde veio, para a tela e a auditoria: nome da lista e/ou número do produto. */
    origem: z
      .object({
        lista: z.string().max(200).nullable().default(null),
        produto: z.number().int().min(1).max(6).nullable().default(null),
      })
      .strict()
      .default({ lista: null, produto: null }),
    preparado_em: z.string().datetime(),
  })
  .strict()
  .superRefine((c, ctx) => {
    if (c.formato === "text") {
      if (c.texto.trim().length === 0) {
        ctx.addIssue({ code: "custom", path: ["texto"], message: "O formato texto precisa de texto." });
      }
      if (c.arquivos.length > 0) {
        ctx.addIssue({ code: "custom", path: ["arquivos"], message: "O formato texto não leva arquivos." });
      }
      return;
    }
    if (c.arquivos.length === 0) {
      ctx.addIssue({ code: "custom", path: ["arquivos"], message: "Imagem e reel precisam de ao menos um arquivo." });
    }
    if (c.texto.length > LIMITE_DE_LEGENDA) {
      ctx.addIssue({ code: "custom", path: ["texto"], message: "A legenda passa do limite." });
    }
    const tipoEsperado = c.formato === "image" ? "image/" : "video/";
    for (const [i, a] of c.arquivos.entries()) {
      if (!a.mime.toLowerCase().startsWith(tipoEsperado)) {
        ctx.addIssue({ code: "custom", path: ["arquivos", i, "mime"], message: "O arquivo não corresponde ao formato." });
      }
    }
  });

export type ConteudoDePublicacao = z.infer<typeof conteudoDePublicacaoSchema>;

/** Lê o jsonb gravado. Lixo vira `null`: quem chama trata como "sem conteúdo", nunca como exceção. */
export function lerConteudo(valor: unknown): ConteudoDePublicacao | null {
  const r = conteudoDePublicacaoSchema.safeParse(valor);
  return r.success ? r.data : null;
}

const junta = (partes: ReadonlyArray<string | null | undefined>) =>
  partes
    .map((x) => (x ?? "").trim())
    .filter((x) => x.length > 0)
    .join("\n\n");

/**
 * El texto final de una publicación: encabezado, contenido y pie. En texto sale todo en un
 * mensaje. En imagen y video WhatsApp solo admite una leyenda junto al archivo: encabezado,
 * texto del contenido y pie van en ella; si no entra en el límite, se descarta el texto del
 * contenido (la pieza ya lo muestra) y quedan encabezado y pie.
 */
export function armarTexto(formato: "text" | "image" | "reel", encabezado: string | null, cuerpo: string, pie: string | null): string {
  const completo = junta([encabezado, cuerpo, pie]);
  if (formato === "text" || completo.length <= LIMITE_DE_LEGENDA) return completo;
  return junta([encabezado, pie]);
}
