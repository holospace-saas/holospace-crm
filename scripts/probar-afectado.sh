#!/usr/bin/env bash
# Roda SÓ os testes afetados pelo que mudou desde a BASE: unitários e invariantes de banco.
#
#   bash scripts/probar-afectado.sh            # base = origin/main (antes de abrir/atualizar um PR)
#   bash scripts/probar-afectado.sh <commit>   # base = o commit em produção (publicar.sh --urgente)
#
# Quem decide o que é afetado é o grafo de imports do Vitest (`--changed`), não uma lista
# escrita à mão: em 10/12/2026 o pgComoSupabase mudou, a lista à mão rodou os 28 arquivos que
# o chamam direto e deixou de fora 3 de cadências que o usam via tests/support/cadencias-pg.ts;
# a `main` ficou vermelha depois de publicar. O `--changed` pega esses 3 sozinho.
#
# O que o grafo NÃO vê: schema (`supabase/`) e o próprio harness do banco. Mudança ali não tem
# atalho honesto: o script reprova e pede o `pnpm test:db` inteiro.
#
# Saída em castelhano: quem lê é o operador (regra do dono do repositório).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BASE="${1:-origin/main}"
LOGS="${TMPDIR:-/tmp}/probar-afectado"
mkdir -p "$LOGS"

if ! git rev-parse -q --verify "$BASE^{commit}" >/dev/null; then
  echo "FALLA: no existe la base $BASE (¿falta git fetch?)"; exit 2
fi
CORTA="$(git rev-parse --short=10 "$BASE")"
echo "== pruebas afectadas por lo que cambió desde $CORTA"

ESQUEMA="$(git diff --name-only "$BASE" -- supabase/ scripts/test-db.sh vitest.db.config.ts tests/invariants/setup* 2>/dev/null | head -5)"
if [ -n "$ESQUEMA" ]; then
  echo "FALLA: el cambio toca el esquema o el arnés de la base:"
  echo "$ESQUEMA" | sed 's/^/         /'
  echo "       Acá las pruebas afectadas no alcanzan: correr pnpm test:db completo."
  exit 1
fi

FALLAS=0

# 1) Unitarias (config por defecto: no incluye tests/invariants).
pnpm -s exec vitest run --changed "$BASE" --passWithNoTests >"$LOGS/unitarias.log" 2>&1
r=$?
RES="$(sed 's/\x1b\[[0-9;]*m//g' "$LOGS/unitarias.log" | grep -E '^ +Test Files' | tail -1 | sed 's/^ *//')"
if [ $r -eq 0 ]; then echo "  OK    unitarias: ${RES:-ninguna afectada}"
else echo "  FALLA unitarias: ${RES:-ver el log} ($LOGS/unitarias.log)"; FALLAS=$((FALLAS + 1)); fi

# 2) Base de datos: primero la lista (segundos); el Postgres efêmero só sobe se houver o que rodar.
ARQS="$(pnpm -s exec vitest list --config vitest.db.config.ts --changed "$BASE" --filesOnly 2>/dev/null \
  | grep -E '^tests/invariants/.+\.test\.ts$' | sort -u)"
N="$(printf '%s\n' "$ARQS" | grep -c . || true)"
if [ "$N" = 0 ]; then
  echo "  OK    base de datos: ninguna afectada"
else
  echo "  ..    base de datos: $N archivos afectados (levanta un Postgres descartable, unos minutos)"
  # A conferência do kit compara com "a última release". Neste fork, perguntar ao GitHub
  # devolve a do repositório original (que pode ainda não estar integrada aqui) ou cai no
  # teto da API anônima. A que vale é a última release já integrada no código da base.
  CONFERENCIA_KIT_RELEASE="${CONFERENCIA_KIT_RELEASE:-$(git describe --tags --abbrev=0 --match 'v[0-9]*' "$BASE" 2>/dev/null)}"
  export CONFERENCIA_KIT_RELEASE
  # shellcheck disable=SC2086
  pnpm -s test:db $ARQS >"$LOGS/base.log" 2>&1
  r=$?
  RES="$(sed 's/\x1b\[[0-9;]*m//g' "$LOGS/base.log" | grep -E '^ +Test Files' | tail -1 | sed 's/^ *//')"
  if [ $r -eq 0 ]; then echo "  OK    base de datos: $RES"
  else echo "  FALLA base de datos: ${RES:-ver el log} ($LOGS/base.log)"; FALLAS=$((FALLAS + 1)); fi
fi

if [ "$FALLAS" -gt 0 ]; then echo "== $FALLAS grupo(s) con fallas"; exit 1; fi
echo "== pruebas afectadas en verde"
