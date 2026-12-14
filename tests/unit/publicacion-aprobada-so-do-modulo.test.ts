import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * `publicacionAprobada` desliga a trava do modo de teste do canal (`pre_go_live`) para um envio.
 * É contexto do SERVIDOR e só o módulo Publicações a grupos pode ligá-lo: quem decide o grupo e o
 * texto é uma pessoa, e o grupo foi ligado de propósito. Qualquer outro arquivo que o ligue abriria
 * um caminho para a IA ou a automação escreverem ao público com o canal ainda fechado.
 */
const RAIZ = path.resolve(__dirname, "../..");
// avisos-de-marca.ts: o aviso de frear/retomar uma marca vai só ao grupo de aprovação, escolhido por uma pessoa.
const PERMITIDOS = new Set(["lib/publicaciones/efectos.ts", "lib/publicaciones/avisos-de-marca.ts"]);

function arquivos(dir: string): string[] {
  return readdirSync(dir).flatMap((nome) => {
    const caminho = path.join(dir, nome);
    if (nome === "node_modules" || nome === ".next") return [];
    if (statSync(caminho).isDirectory()) return arquivos(caminho);
    return /\.(ts|tsx)$/.test(nome) && !/\.test\./.test(nome) ? [caminho] : [];
  });
}

describe("publicacionAprobada", () => {
  it("só o módulo de publicações liga o contexto", () => {
    const ligam = ["lib", "app", "workers"]
      .flatMap((d) => arquivos(path.join(RAIZ, d)))
      .filter((f) => /publicacionAprobada\s*:\s*true/.test(readFileSync(f, "utf8")))
      .map((f) => path.relative(RAIZ, f))
      .filter((f) => !PERMITIDOS.has(f));
    expect(ligam).toEqual([]);
  });

  it("controle positivo: o módulo de fato o liga (a varredura está viva)", () => {
    expect(readFileSync(path.join(RAIZ, "lib/publicaciones/efectos.ts"), "utf8")).toMatch(/publicacionAprobada\s*:\s*true/);
  });
});
