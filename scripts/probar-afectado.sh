#!/usr/bin/env bash
# Roda SÓ os testes afetados pelo que mudou desde a BASE: unitários e invariantes de banco.
#
#   bash scripts/probar-afectado.sh            # base = origin/main (o gancho pre-push usa o merge-base)
#   bash scripts/probar-afectado.sh <commit>   # base = o commit em produção (publicar.sh --urgente)
#
# Quem decide o que é afetado é o grafo de imports (scripts/pruebas-afectadas.mjs, direto E
# indireto, em segundos), não uma lista escrita à mão: em 10/12/2026 o pgComoSupabase mudou,
# a lista à mão rodou os 28 arquivos que o chamam direto e deixou de fora 3 de cadências que o
# usam via tests/support/cadencias-pg.ts; a `main` ficou vermelha depois de publicar.
#
# Divisão de trabalho com o CI (medida em 11/12/2026):
#   - unitários: o `verify` (obrigatório) roda as cercas e a suíte `produto` INTEIRA. Aqui roda
#     só o `produto` afetado (até TOPE_UNIT=300 arquivos; acima disso é quase a suíte inteira e fica
#     com o `verify`), para o vermelho aparecer antes do push. As cercas ficam com o CI:
#     leem o repositório (o grafo não as vê) e 3 delas reprovam no macOS por ambiente (bash 3.2,
#     locale), não por defeito.
#   - banco: `invariants` NÃO é obrigatório neste fork. Este script é a barreira: o que o grafo
#     acha, roda aqui num Postgres descartável.
# O que o grafo NÃO vê — schema (`supabase/`) e o próprio arnês do banco — não tem atalho
# honesto: o script reprova e pede o `pnpm test:db` inteiro.
#
# Saída em castelhano: quem lê é o operador (regra do dono do repositório).
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BASE="${1:-origin/main}"
LOGS="${TMPDIR:-/tmp}/probar-afectado"
mkdir -p "$LOGS"
INICIO=$(date +%s)

if ! git rev-parse -q --verify "$BASE^{commit}" >/dev/null; then
  echo "FALLA: no existe la base $BASE (¿falta git fetch?)"; exit 2
fi
CORTA="$(git rev-parse --short=10 "$BASE")"
echo "== pruebas afectadas por lo que cambió desde $CORTA"

ESQUEMA="$( { git diff --name-only "$BASE"; git ls-files -o --exclude-standard; } \
  | grep -E '^(supabase/|scripts/test-db\.sh$|vitest\.db\.config\.ts$|tests/invariants/setup)' | sort -u | head -5)"
if [ -n "$ESQUEMA" ]; then
  echo "FALLA: el cambio toca el esquema o el arnés de la base:"
  echo "$ESQUEMA" | sed 's/^/         /'
  echo "       Acá las pruebas afectadas no alcanzan: correr pnpm test:db completo."
  exit 1
fi

if ! node scripts/pruebas-afectadas.mjs "$BASE" >"$LOGS/lista.txt" 2>"$LOGS/lista.err"; then
  echo "FALLA: no pude calcular las pruebas afectadas ($LOGS/lista.err)"; exit 2
fi
GLOBAL="$(grep '^global ' "$LOGS/lista.txt" | cut -d' ' -f2-)"
UNIT="$(grep '^unit ' "$LOGS/lista.txt" | cut -d' ' -f2-)"
DB="$(grep '^db ' "$LOGS/lista.txt" | cut -d' ' -f2-)"
cuantos() { printf '%s' "$1" | grep -c . || true; }

FALLAS=0
TOPE_UNIT="${TOPE_UNIT:-300}"

# 1) Unitárias (projeto `produto`).
if [ -n "$GLOBAL" ]; then
  echo "  --    unitarias: el cambio toca $(echo "$GLOBAL" | tr '\n' ' ')→ afecta a todas;"
  echo "        la suite completa la corre verify (obligatorio) en GitHub."
elif [ -z "$UNIT" ]; then
  echo "  OK    unitarias: ninguna afectada"
elif [ "$(cuantos "$UNIT")" -gt "$TOPE_UNIT" ]; then
  # Arquivo central (lib/env.ts, o dicionário de i18n, o catálogo de navegação) alcança ~3.000 dos
  # ~4.500 arquivos: na Mac seria a suíte inteira. O `verify` obrigatório já roda todos.
  echo "  --    unitarias: $(cuantos "$UNIT") archivos afectados (el cambio toca un archivo central);"
  echo "        más de $TOPE_UNIT no se corren en la Mac: las corre verify (obligatorio) en GitHub."
else
  echo "  ..    unitarias: $(cuantos "$UNIT") archivos afectados"
  # shellcheck disable=SC2086
  pnpm -s exec vitest run --project produto --passWithNoTests $UNIT >"$LOGS/unitarias.log" 2>&1
  r=$?
  RES="$(sed 's/\x1b\[[0-9;]*m//g' "$LOGS/unitarias.log" | grep -E '^ +Test Files' | tail -1 | sed 's/^ *//')"
  if [ $r -eq 0 ]; then echo "  OK    unitarias: ${RES:-ninguna en el proyecto produto (son cercas: las corre verify)}"
  else
    # Só reprova o que falha POR este cambio. O arquivo que falha também no código da BASE (rodado
    # num worktree descartável, com os mesmos node_modules e .env.local) é falha anterior — p.ex.
    # tests/unit/historico-cron.test.ts, que na Mac de 11/12/2026 reprova pelo .env.local.
    FALHOS="$(sed 's/\x1b\[[0-9;]*m//g' "$LOGS/unitarias.log" | grep -oE '^ FAIL +(\|[a-z]+\| +)?[^ ]+\.(test|spec)\.[cm]?[jt]sx?' \
      | grep -oE '[^ |]+\.(test|spec)\.[cm]?[jt]sx?$' | sort -u)"
    PREVIAS=""; NUEVAS="$FALHOS"
    if [ -n "$FALHOS" ]; then
      WT="$LOGS/base-wt"
      git worktree remove --force "$WT" >/dev/null 2>&1; rm -rf "$WT"
      if git worktree add -q --detach "$WT" "$BASE" 2>/dev/null; then
        ln -s "$ROOT/node_modules" "$WT/node_modules"
        for e in .env .env.local; do [ -f "$ROOT/$e" ] && ln -s "$ROOT/$e" "$WT/$e"; done
        EXISTEM="$(for t in $FALHOS; do [ -f "$WT/$t" ] && echo "$t"; done)"
        if [ -n "$EXISTEM" ]; then
          # shellcheck disable=SC2086
          ( cd "$WT" && pnpm -s exec vitest run --project produto $EXISTEM ) >"$LOGS/unitarias-base.log" 2>&1
          FALHAM_NA_BASE="$(sed 's/\x1b\[[0-9;]*m//g' "$LOGS/unitarias-base.log" | grep -oE '^ FAIL +(\|[a-z]+\| +)?[^ ]+\.(test|spec)\.[cm]?[jt]sx?' \
            | grep -oE '[^ |]+\.(test|spec)\.[cm]?[jt]sx?$' | sort -u)"
          PREVIAS="$(comm -12 <(echo "$FALHOS") <(echo "$FALHAM_NA_BASE") | grep . || true)"
          NUEVAS="$(comm -23 <(echo "$FALHOS") <(echo "$FALHAM_NA_BASE") | grep . || true)"
        fi
        git worktree remove --force "$WT" >/dev/null 2>&1; rm -rf "$WT"
      fi
    fi
    if [ -n "$FALHOS" ] && [ -z "$NUEVAS" ]; then
      echo "  OK    unitarias: ${RES}; las que fallan ya fallaban en $CORTA (no son de este cambio):"
      echo "$PREVIAS" | sed 's/^/          /'
    else
      echo "  FALLA unitarias: ${RES:-ver el log} ($LOGS/unitarias.log)"
      if [ -n "$NUEVAS" ]; then
        echo "$NUEVAS" | head -10 | sed 's/^/          falla por este cambio: /'
        N="$(cuantos "$NUEVAS")"; [ "$N" -gt 10 ] && echo "          ... y $((N - 10)) más (lista completa en el log)"
      fi
      [ -n "$PREVIAS" ] && echo "$PREVIAS" | sed 's/^/          ya fallaba antes:      /'
      FALLAS=$((FALLAS + 1))
    fi
  fi
fi

# 2) Banco: o Postgres efêmero só sobe se houver o que rodar.
if [ -z "$DB" ]; then
  echo "  OK    base de datos: ninguna afectada"
else
  echo "  ..    base de datos: $(cuantos "$DB") archivos afectados (levanta un Postgres descartable, unos minutos)"
  # A conferência do kit compara com "a última release". Neste fork, perguntar ao GitHub
  # devolve a do repositório original (que pode ainda não estar integrada aqui) ou cai no
  # teto da API anônima. A que vale é a última release já integrada no código da base.
  CONFERENCIA_KIT_RELEASE="${CONFERENCIA_KIT_RELEASE:-$(git describe --tags --abbrev=0 --match 'v[0-9]*' "$BASE" 2>/dev/null)}"
  export CONFERENCIA_KIT_RELEASE
  # shellcheck disable=SC2086
  pnpm -s test:db $DB >"$LOGS/base.log" 2>&1
  r=$?
  RES="$(sed 's/\x1b\[[0-9;]*m//g' "$LOGS/base.log" | grep -E '^ +Test Files' | tail -1 | sed 's/^ *//')"
  if [ $r -eq 0 ]; then echo "  OK    base de datos: $RES"
  else echo "  FALLA base de datos: ${RES:-ver el log} ($LOGS/base.log)"; FALLAS=$((FALLAS + 1)); fi
fi

DUR=$(( $(date +%s) - INICIO ))
if [ "$FALLAS" -gt 0 ]; then echo "== $FALLAS grupo(s) con fallas (${DUR}s)"; exit 1; fi
echo "== pruebas afectadas en verde (${DUR}s)"
