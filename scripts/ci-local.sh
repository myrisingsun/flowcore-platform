#!/usr/bin/env bash
# Локальный прогон проверок ci.yml на машине разработчика (без GitHub Actions).
# Использование: scripts/ci-local.sh [backend|frontend|e2e|all] (по умолчанию all)
#
# backend  — ruff check, ruff format --check, mypy app/domain, сканер публичного дерева
#            (tools/public_scan.py --git-ls, ADR-42), pytest (unit + golden + api)
#            на временном PostgreSQL 16 в Docker; контейнер удаляется с томами (docker rm -fv).
#            excel-formulas (LibreOffice) — только если есть soffice, иначе пропуск с пометкой.
# frontend — eslint, tsc, vitest, vite build.
# e2e      — Playwright (браузер ставится один раз: npx playwright install chromium).
#
# Python — backend/.venv (создаётся при первом запуске), Node — из PATH (22).
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-all}"
case "$TARGET" in backend|frontend|e2e|all) ;; *) echo "Неизвестная цель: $TARGET"; exit 2 ;; esac

RESULTS=()
FAILED=0
step() {  # step "название" команда...
  local name="$1"; shift
  local started=$SECONDS
  echo "── $name"
  if "$@"; then
    RESULTS+=("ok    $name ($((SECONDS - started)) с)")
  else
    RESULTS+=("FAIL  $name ($((SECONDS - started)) с)")
    FAILED=1
  fi
}

PG_NAME=""
cleanup() {
  if [ -n "$PG_NAME" ]; then docker rm -fv "$PG_NAME" >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT

backend() {
  cd "$ROOT/backend" || return 1
  if [ ! -x .venv/bin/python ]; then
    python3.12 -m venv .venv && .venv/bin/pip install -q -e ".[dev]" || return 1
  fi
  local PY=.venv/bin
  step "ruff check" "$PY/ruff" check .
  step "ruff format" "$PY/ruff" format --check .
  step "mypy app/domain" "$PY/mypy" app/domain
  step "сканер публичного дерева" "$PY/python" "$ROOT/tools/public_scan.py" "$ROOT" --git-ls

  PG_NAME="headcount-ci-local-$$"
  local url
  url="$(GITHUB_ENV='' "$ROOT/scripts/ci-postgres.sh" start "$PG_NAME")" \
    || { RESULTS+=("FAIL  postgres:16 не запустился"); FAILED=1; return; }
  step "pytest (unit + golden + api)" env DATABASE_URL="$url" TEST_DATABASE_URL="$url" \
    SECRET_KEY=ci-only-secret-key-not-used-anywhere-else ENV=local "$PY/pytest" -q -p no:cacheprovider
  if command -v soffice >/dev/null 2>&1; then
    step "excel-formulas (LibreOffice)" env DATABASE_URL="$url" TEST_DATABASE_URL="$url" \
      SECRET_KEY=ci-only-secret-key-not-used-anywhere-else ENV=local \
      "$PY/pytest" -m excel_formulas -q -p no:cacheprovider
  else
    RESULTS+=("skip  excel-formulas — нет soffice (brew install --cask libreoffice)")
  fi
  "$ROOT/scripts/ci-postgres.sh" stop "$PG_NAME"; PG_NAME=""
}

frontend() {
  cd "$ROOT/frontend" || return 1
  [ -d node_modules ] || npm ci --silent || return 1
  step "eslint" npm run -s lint
  step "tsc" npm run -s typecheck
  step "vitest" npx vitest run
  step "vite build" npm run -s build
}

e2e() {
  cd "$ROOT/frontend" || return 1
  [ -d node_modules ] || npm ci --silent || return 1
  step "e2e (Playwright)" npm run -s test:e2e
}

case "$TARGET" in
  backend) backend ;;
  frontend) frontend ;;
  e2e) e2e ;;
  all) backend; frontend; e2e ;;
esac

echo
echo "Итог ($TARGET), коммит $(git -C "$ROOT" rev-parse --short HEAD)$(git -C "$ROOT" diff --quiet HEAD || echo ' + незакоммиченные изменения'):"
printf '  %s\n' "${RESULTS[@]}"
exit $FAILED
