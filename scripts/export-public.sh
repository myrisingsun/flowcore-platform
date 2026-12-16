#!/usr/bin/env bash
# Выгрузка проверенного публичного снимка без истории.
# Использование: scripts/export-public.sh <каталог-назначения> [коммит]   (по умолчанию HEAD)
# Каталог не должен существовать. При ошибке после создания каталог остаётся для разбора.
set -euo pipefail

if [ $# -lt 1 ] || [ $# -gt 2 ]; then
  echo "Использование: $0 <каталог-назначения> [коммит]" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(git -C "$SCRIPT_DIR" rev-parse --show-toplevel)"
REV="${2:-HEAD}"
DEST_ARG="$1"

if [ -e "$DEST_ARG" ] || [ -L "$DEST_ARG" ]; then
  echo "Отказ: каталог назначения уже существует: $DEST_ARG" >&2
  exit 1
fi
DEST_PARENT="$(cd "$(dirname "$DEST_ARG")" && pwd)"
DEST="$DEST_PARENT/$(basename "$DEST_ARG")"

PY="$REPO/backend/.venv/bin/python"
[ -x "$PY" ] || PY="python3"
if ! "$PY" -c 'import PIL' 2>/dev/null; then
  echo "Отказ: для сканера нужен Pillow ($PY). Установите зависимости backend." >&2
  exit 1
fi
if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
  echo "Отказ: нужен работающий Docker (проверка gitleaks)." >&2
  exit 1
fi
DENY="$REPO/.private/denylist.txt"
if [ ! -f "$DENY" ]; then
  echo "Отказ: нет списка запрещённых слов .private/denylist.txt" >&2
  exit 1
fi

fail() {
  echo "ОШИБКА: $1" >&2
  echo "Каталог $DEST оставлен для разбора; удалите его вручную." >&2
  exit 1
}

mkdir "$DEST"
echo "== git archive $REV -> $DEST"
git -C "$REPO" archive "$REV" | tar -x -C "$DEST" || fail "распаковка архива"

echo "== удаление исключённых путей"
while IFS= read -r p; do
  [ -n "$p" ] || continue
  case "$p" in /*|*..*) fail "недопустимый путь в списке исключений" ;; esac
  target="$DEST/${p%/}"
  [ -e "$target" ] || [ -L "$target" ] || continue
  real="$(cd "$(dirname "$target")" && pwd -P)/$(basename "$target")"
  case "$real" in
    "$(cd "$DEST" && pwd -P)"/?*) ;;
    *) fail "путь вне каталога выгрузки" ;;
  esac
  if [ -d "$target" ] && [ ! -L "$target" ]; then rm -r -- "$target"; else rm -- "$target"; fi
done < <("$PY" "$REPO/tools/public_scan.py" --print-excluded "$DEST") || fail "список исключений"

echo "== проверка состава"
for d in .private docs/sprints docs/superpowers .superpowers docs/reference; do
  [ ! -e "$DEST/$d" ] || fail "присутствует $d"
done
bad_env="$(find "$DEST" -name '.env*' -not -name '*.env.example' -not -name '.env.example' -not -path "$DEST/.git/*" | head -1)"
[ -z "$bad_env" ] || fail "найден файл .env (путь: ${bad_env#"$DEST"/})"

echo "== сканер публичного дерева"
"$PY" "$REPO/tools/public_scan.py" "$DEST" --deny "$DENY" || fail "сканер нашёл запрещённое (код $?)"

echo "== gitleaks"
docker run --rm -v "$DEST":/repo:ro zricethezav/gitleaks:v8.21.2 dir /repo --no-banner --redact \
  || fail "gitleaks нашёл секреты или не запустился"

echo "== коммит"
export GIT_AUTHOR_NAME=FlowCore GIT_AUTHOR_EMAIL=noreply@flowcore.invalid
export GIT_COMMITTER_NAME=FlowCore GIT_COMMITTER_EMAIL=noreply@flowcore.invalid
G=(git -C "$DEST" -c core.hooksPath=/dev/null -c commit.gpgsign=false
   -c user.name=FlowCore -c user.email=noreply@flowcore.invalid)
git -C "$DEST" init -q -b main || fail "git init"
"${G[@]}" add -A || fail "git add"
"${G[@]}" commit -q --no-verify -m "chore: initial import" || fail "git commit"

echo "Файлов: $("${G[@]}" ls-files | wc -l | tr -d ' ')"
echo "Коммит: $("${G[@]}" rev-parse HEAD)"
echo "Каталог: $DEST"
