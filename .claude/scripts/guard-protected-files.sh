#!/usr/bin/env bash
# PreToolUse-гвард: блокирует правки защищённых файлов (exit 2 = блок).
#  - эталоны golden-тестов (расхождение = дефект кода, эталон не правим);
#  - уже существующие миграции Alembic (схема меняется только новой миграцией);
#  - .env* кроме .env.example.
set -euo pipefail

input=$(cat)
path=$(printf '%s' "$input" | python3 -c 'import sys, json; d = json.load(sys.stdin); print(d.get("tool_input", {}).get("file_path", ""))' 2>/dev/null || true)
[ -z "$path" ] && exit 0

block() { echo "ЗАБЛОКИРОВАНО: $1 ($path)" >&2; exit 2; }

case "$path" in
  */.env.example) exit 0 ;;
  */.env|*/.env.*) block "секреты храним только локально / в GitHub Secrets" ;;
  */docs/tests/golden/*) block "эталон golden-тестов не правится — чинить код" ;;
  */backend/alembic/versions/*)
    [ -e "$path" ] && block "существующую миграцию не меняем — добавьте новую"
    ;;
esac
exit 0
