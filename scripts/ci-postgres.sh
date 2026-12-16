#!/usr/bin/env bash
# Временный PostgreSQL 16 для тестов backend — в CI (ci.yml) и локально (ci-local.sh).
# Работает одинаково на ubuntu-latest и на self-hosted раннере macOS: контейнер со
# случайным портом на 127.0.0.1, поэтому несколько прогонов на одной машине не мешают
# друг другу (в отличие от services: с портом 5432 — их нет на раннерах macOS).
#
#   scripts/ci-postgres.sh start <имя>   — запустить, дождаться готовности, напечатать URL
#   scripts/ci-postgres.sh stop <имя>    — удалить контейнер вместе с томом (docker rm -fv)
#
# В GitHub Actions start дописывает DATABASE_URL, TEST_DATABASE_URL и PG_CONTAINER в $GITHUB_ENV.
set -euo pipefail

cmd="${1:?start|stop}"
name="${2:?имя контейнера}"

case "$cmd" in
  start)
    docker rm -fv "$name" >/dev/null 2>&1 || true
    docker run -d --rm --name "$name" -p 127.0.0.1::5432 \
      -e POSTGRES_DB=headcount_test -e POSTGRES_USER=headcount -e POSTGRES_PASSWORD=ci-only-password \
      postgres:16 >/dev/null
    for _ in $(seq 1 60); do
      if docker exec "$name" pg_isready -U headcount -d headcount_test >/dev/null 2>&1; then
        port="$(docker port "$name" 5432/tcp | head -1 | sed 's/.*://')"
        url="postgresql+asyncpg://headcount:ci-only-password@127.0.0.1:${port}/headcount_test"
        if [ -n "${GITHUB_ENV:-}" ]; then
          { echo "PG_CONTAINER=$name"; echo "DATABASE_URL=$url"; echo "TEST_DATABASE_URL=$url"; } >> "$GITHUB_ENV"
        fi
        echo "$url"
        exit 0
      fi
      sleep 1
    done
    docker logs --tail=30 "$name" >&2 || true
    docker rm -fv "$name" >/dev/null 2>&1 || true
    echo "PostgreSQL не поднялся за 60 с" >&2
    exit 1
    ;;
  stop)
    docker rm -fv "$name" >/dev/null 2>&1 || true
    ;;
  *)
    echo "Неизвестная команда: $cmd" >&2
    exit 2
    ;;
esac
