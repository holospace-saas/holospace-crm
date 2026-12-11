#!/usr/bin/env node
// Lista os arquivos de teste afetados pelo que mudou desde uma BASE, pelo grafo de imports
// do repositório (direto E indireto), em segundos.
//
//   node scripts/pruebas-afectadas.mjs <base>
//
// Saída (uma linha por arquivo, prefixada):
//   unit <arquivo>   teste da suíte padrão (vitest.config.ts, projeto "produto" ou "cercas")
//   db <arquivo>     invariante de banco (tests/invariants/**, roda via pnpm test:db)
//   global <arquivo> mudança que afeta tudo (config de teste, dependências): sem atalho honesto
//
// Por que não `vitest --changed`: para a suíte padrão ele transforma o repositório inteiro
// antes de decidir; medido em 11/12/2026, 35 min na Mac. Este script lê só os especificadores
// de import (ts.preProcessFile, o mesmo que o vitest.cercas.ts usa) e anda o grafo ao contrário.
//
// O que o grafo NÃO vê: leitura de arquivo em tempo de execução (fs) — é o caso das cercas,
// que leem o repositório; por isso probar-afectado.sh roda TODAS as cercas sempre (são rápidas).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";

const RAIZ = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const BASE = process.argv[2];
if (!BASE) {
  console.error("uso: node scripts/pruebas-afectadas.mjs <base>");
  process.exit(2);
}
const git = (...args) =>
  execFileSync("git", ["-C", RAIZ, ...args], { encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\n")
    .filter(Boolean);

const FONTE = /\.(?:[cm]?[jt]sx?)$/;
const TESTE = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/;
// Mesmos excludes da suíte padrão (vitest.config.ts) — o que fica fora dela não é "unit".
const FORA_DA_UNIT = [/^tests\/e2e\//, /^tests\/mysql\//, /^tests\/journeys\//, /^experiments\/extensoes\//, /^\.claude\//, /(^|\/)node_modules\//, /^\.next\//, /^dist\//];
const DB = /^tests\/invariants\/.+\.test\.ts$/;
// Arquivos que mudam o comportamento de TODA a suíte: o grafo não diz quem é afetado.
const GLOBAIS = [
  /^vitest\.config\.ts$/, /^vitest\.cercas\.ts$/, /^tests\/setup\//,
  /^package\.json$/, /^pnpm-lock\.yaml$/, /^patches\//, /^tsconfig\.json$/,
];

const arquivos = git("ls-files", "-co", "--exclude-standard").filter(
  (f) => FONTE.test(f) && !/(^|\/)node_modules\//.test(f) && existsSync(join(RAIZ, f)),
);
const existe = new Set(arquivos);
const outrosExistentes = (f) => existe.has(f) || (existsSync(join(RAIZ, f)) && statSync(join(RAIZ, f)).isFile());

const EXT = ["", ".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs", ".cjs", ".json", "/index.ts", "/index.tsx", "/index.js"];
function resolver(de, esp) {
  let base;
  if (esp.startsWith("@/")) base = esp.slice(2);
  else if (esp.startsWith(".")) base = join(dirname(de), esp);
  else return null; // pacote: fora do repositório
  base = normalize(base).replace(/\\/g, "/");
  const candidatos = EXT.map((e) => base + e);
  // TS com especificador ".js" apontando para ".ts".
  if (/\.[cm]?js$/.test(base)) candidatos.push(base.replace(/\.([cm]?)js$/, ".$1ts"), base.replace(/\.js$/, ".tsx"));
  return candidatos.find(outrosExistentes) ?? null;
}

// vi.mock / importActual / doMock com caminho: o preProcessFile não os vê como import.
const MOCK = /\b(?:mock|doMock|unmock|importActual|importMock)\(\s*["'`]([^"'`\n]+)["'`]/g;

const dependentes = new Map(); // alvo -> Set(quem importa)
for (const f of arquivos) {
  let fonte;
  try {
    fonte = readFileSync(join(RAIZ, f), "utf8");
  } catch {
    continue;
  }
  const esps = ts.preProcessFile(fonte, true, true).importedFiles.map((i) => i.fileName);
  for (const m of fonte.matchAll(MOCK)) esps.push(m[1]);
  for (const esp of esps) {
    const alvo = resolver(f, esp);
    if (!alvo || alvo === f) continue;
    if (!dependentes.has(alvo)) dependentes.set(alvo, new Set());
    dependentes.get(alvo).add(f);
  }
}

// Mudou = commits desde a base + o que está na árvore (modificado ou novo) + apagados.
const mudados = new Set([
  ...git("diff", "--name-only", BASE),
  ...git("ls-files", "-o", "--exclude-standard"),
]);

const globais = [...mudados].filter((f) => GLOBAIS.some((r) => r.test(f)));
for (const f of globais) process.stdout.write(`global ${f}\n`);

const afetados = new Set();
const fila = [...mudados];
while (fila.length) {
  const f = fila.pop();
  if (afetados.has(f)) continue;
  afetados.add(f);
  for (const d of dependentes.get(f) ?? []) if (!afetados.has(d)) fila.push(d);
}

const saida = [];
for (const f of afetados) {
  if (!TESTE.test(f) || !existe.has(f)) continue;
  if (DB.test(f)) saida.push(`db ${f}`);
  else if (!f.startsWith("tests/invariants/") && !FORA_DA_UNIT.some((r) => r.test(f))) saida.push(`unit ${f}`);
}
process.stdout.write(saida.sort().map((l) => `${l}\n`).join(""));
