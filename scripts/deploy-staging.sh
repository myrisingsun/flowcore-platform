#!/usr/bin/env bash
# Выкатка staging с машины разработчика без GitHub Actions (решение 08.12.2026).
# Использование: scripts/deploy-staging.sh [коммит]   (по умолчанию HEAD)
#
# Шаги — как в deploy.yml, но образы собираются на сервере из коммита:
#   1. коммит должен быть уже в GitHub (git branch -r --contains);
#   2. git archive коммита -> /srv/headcount/build/<тег> на сервере;
#   3. docker build api / web / worker с тегом sha-<7> (имена <префикс>/headcount-* — как в compose);
#   4. docker-compose.prod.yml и release.env -> *.prev (откат), новый compose из коммита;
#   5. alembic upgrade head -> up -d --remove-orphans -> /health (5 попыток) -> worker запущен;
#   6. образы <префикс>/headcount-* других тегов, кроме текущего и предыдущего, удаляются; каталог сборки — тоже.
# Откат: на сервере вернуть *.prev и выполнить $DC up -d --remove-orphans (миграции не откатываются).
#   Образ до спринта 56 с БД на миграции 0038 и новее работает не полностью: очистка данных и удаление
#   документа, который стоит в гейте, завершаются ошибкой. Полный откат к такому образу:
#     1. копия БД (docs/ops/restore.md, «Внеплановый бэкап»);
#     2. новым образом, до возврата *.prev: $DC stop api worker scheduler, затем
#        $DC run --rm api alembic downgrade 0037 — этапы, гейты, роли процессов и их история теряются;
#     3. вернуть *.prev и выполнить $DC up -d --remove-orphans.
# Параметры окружения:
#   STAGING_SSH  — обязательно, пользователь@сервер для SSH (например deploy@203.0.113.10);
#   STAGING_KEY  — путь к ключу (например ~/.ssh/<ключ выкатки>); не задан — ssh без -i;
#   IMAGE_PREFIX — префикс имён образов, по умолчанию localhost/headcount (локально собранные образы); записывается в release.env.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REF="${1:-HEAD}"
HOST="${STAGING_SSH:?задайте STAGING_SSH=user@host}"
KEY="${STAGING_KEY:-}"
PREFIX="${IMAGE_PREFIX:-localhost/headcount}"

SHA="$(git -C "$ROOT" rev-parse --verify "${REF}^{commit}")"
TAG="sha-${SHA:0:7}"
git -C "$ROOT" fetch -q origin
if [ -z "$(git -C "$ROOT" branch -r --contains "$SHA")" ]; then
  echo "Коммит ${SHA:0:7} не найден в origin: сначала git push." >&2
  exit 1
fi

SSH=(ssh)
[ -z "$KEY" ] || SSH+=(-i "$KEY")
SSH+=(-o ConnectTimeout=20 -o ServerAliveInterval=30 "$HOST")
BUILD="/srv/headcount/build/$TAG"

echo "== выгрузка $TAG на сервер"
git -C "$ROOT" archive --format=tar "$SHA" | "${SSH[@]}" "rm -rf '$BUILD' && mkdir -p '$BUILD' && tar -x -C '$BUILD'"

"${SSH[@]}" bash -s -- "$TAG" "$BUILD" "$PREFIX" <<'REMOTE'
set -euo pipefail
TAG="$1"; BUILD="$2"; PREFIX="$3"
trap 'rm -rf "$BUILD"' EXIT

echo "== сборка образов $TAG"
cd "$BUILD"
for img in api web worker; do
  docker build -q -f "infra/docker/$img.Dockerfile" -t "$PREFIX/headcount-$img:$TAG" . >/dev/null
  echo "   headcount-$img:$TAG"
done

cd /srv/headcount/staging
[ -f .env ] || { echo "Нет /srv/headcount/staging/.env"; exit 1; }
PREV_TAG="$(sed -n 's/^IMAGE_TAG=//p' release.env 2>/dev/null || true)"
[ -f docker-compose.prod.yml ] && cp docker-compose.prod.yml docker-compose.prod.yml.prev
[ -f release.env ] && cp release.env release.env.prev
cp "$BUILD/infra/docker-compose.prod.yml" docker-compose.prod.yml
printf 'IMAGE_TAG=%s\nIMAGE_PREFIX=%s\n' "$TAG" "$PREFIX" > release.env
DC="docker compose -p headcount-staging --env-file .env --env-file release.env -f docker-compose.prod.yml"

echo "== миграции"
# stdin этого скрипта — сам скрипт (bash -s): docker compose run/exec читают stdin
# и без </dev/null съедают остаток скрипта — выкатка молча обрывается после миграции.
$DC run --rm api alembic upgrade head </dev/null
echo "== запуск"
$DC up -d --remove-orphans

for i in 1 2 3 4 5; do
  if $DC exec -T api python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=5).status == 200 else 1)" </dev/null 2>/dev/null; then
    echo "health OK (попытка $i), тег $TAG"
    if ! $DC ps --status running --services | grep -x worker >/dev/null; then
      $DC logs --tail=50 worker
      echo "Сервис worker не запущен. Откат: вернуть *.prev и $DC up -d --remove-orphans"
      exit 1
    fi
    echo "== уборка образов (остаются $TAG и ${PREV_TAG:-—})"
    docker images --format '{{.Repository}}:{{.Tag}}' \
      | grep -E "^$PREFIX/headcount-(api|web|worker):" \
      | grep -vE ":($TAG|${PREV_TAG:-$TAG})\$" \
      | xargs -r docker rmi >/dev/null || true
    docker image prune -f >/dev/null
    echo "alembic: $($DC exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select version_num from alembic_version"' </dev/null)"
    df -h / | tail -1
    exit 0
  fi
  echo "health: попытка $i из 5 не удалась"
  sleep 6
done
$DC logs --tail=50 api
echo "Выкатка $TAG не прошла /health. Откат: вернуть *.prev и $DC up -d --remove-orphans"
exit 1
REMOTE
