# Инфраструктура

## Схема окружений на одной VDS

Два compose-проекта: `headcount-prod` и `headcount-staging`, у каждого своя БД, тома и каталог `/srv/headcount/<env>`.
Порты 80/443 на хосте может занять только один проект, поэтому:

| Окружение | HTTP_PORT | HTTPS_PORT | Адрес |
|---|---|---|---|
| prod | 80 | 443 | `https://<IP или домен>` |
| staging | 8080 | 8443 | `https://<IP или домен>:8443` |

- У каждого окружения свой Caddy (контейнер `web`), общего входа нет; порты задаются в серверном `.env`.
- Наружу дополнительно нужно открыть **8443/tcp** (порт 8080 открывать не нужно: редирект на http отключён). Изменение ufw выполняется только по подтверждению владельца сервера.
- Порт PostgreSQL и порт API не публикуются.
- Когда появится домен и DNS, staging можно перевести на отдельный поддомен на 443 только через общий входной прокси; в MVP не делаем.

## TLS

`TLS_MODE` - режим сертификата: `internal` (внутренний CA Caddy, браузер предупреждает), `acme_ip` (доверенный сертификат Let's Encrypt на IP, профиль shortlived ~6 дней, продлевается автоматически; порты 80 и 443 должны быть открыты), `acme_ip_test` (то же на тестовом CA LE - для проверки), `acme` (Let's Encrypt для домена; без домена можно `DOMAIN=203-0-113-10.sslip.io`). `HSTS_VALUE=max-age=31536000` включать только с доменом.

## Файлы на сервере

`/srv/headcount/<env>/`: `.env` (создаётся вручную, права 600), `docker-compose.prod.yml` и `release.env` (пишет деплой). Бэкапы: `BACKUP_DIR=/srv/backups/<env>`. Архивы тома доказательств — `/srv/backups/<env>/evidence/` (каталог создаёт сам compose-проект, см. ниже).

## Ручные операции (на сервере)

```
cd /srv/headcount/<env>
DC="docker compose -p headcount-<env> --env-file .env --env-file release.env -f docker-compose.prod.yml"
$DC run --rm api python -m app.cli load-seed /app/seed
```

## Модуль рисков: уведомления и доказательства

- Сервис `scheduler` (тот же образ, что `api`) раз в час запускает `python -m app.cli risk-digest`: напоминания по срокам мероприятий (одно на меру и срок) и недельный дайджест в день недели из настроек контура (один на неделю). Повторные запуски идемпотентны; деплой поднимает сервис вместе с остальными (`up -d`). Ручной запуск: `$DC run --rm api python -m app.cli risk-digest [--digest|--no-digest]`.
- Файлы доказательств мероприятий — том `risk_evidence` (`/data/risk-evidence`, каталог 0700, файлы 0600). В бэкап БД том не входит — его бэкапит сервис `evidence-backup`. Файлы без записи в БД (после отката миграции 0018, сбоя загрузки) и недописанные `*.tmp` старше часа удаляет `$DC run --rm api python -m app.cli risk-evidence-gc` (сначала `--dry-run`); после отката 0018 том можно очистить целиком.
- Часовой пояс «сегодня» сервиса — `TIMEZONE` (по умолчанию `Europe/Moscow`).
- Бэкап тома доказательств — сервис `evidence-backup` (образ `headcount-api`, скрипт `infra/docker/evidence-backup.sh` в образе как `evidence-backup`): ежедневно в 02:30 UTC, после дампа БД в 02:00 UTC, `tar.gz` тома `risk_evidence` (подключён только для чтения) в `/srv/backups/<env>/evidence/evidence-ГГГГММДД-ЧЧММСС.tar.gz` (0600), ссылка `evidence-latest.tar.gz`, хранение 30 дней. Работает под uid 10001 (владелец файлов тома), без сети, с `read_only`, `cap_drop: ALL`, `no-new-privileges`. Каталог `evidence/` (uid 10001, 0700) при каждом `up` создаёт одноразовый `evidence-backup-init` (root только с `CHOWN`/`DAC_OVERRIDE`/`FOWNER`, без сети; после выполнения — `Exited (0)`), отдельный шаг в деплое не нужен. Внеплановый запуск: `docker exec headcount-<env>-evidence-backup-1 evidence-backup`. Архив содержит ПДн; проверка и восстановление — `docs/ops/restore.md`.

## Очередь заданий: сервис worker (ADR-18)

- Сервис `worker` (образ `headcount-worker`, `infra/docker/worker.Dockerfile`) выполняет задания очереди — пакеты должностных инструкций в DOCX или PDF: `python -m app.cli jobs-worker`. Образ — та же база, зависимости Python и пользователь `app` (uid/gid 10001), что у `api`, плюс LibreOffice Writer без GUI (`libreoffice-writer-nogui`) и шрифты DejaVu, Liberation (метрики Times New Roman / Arial) и Open Sans формы по умолчанию. LibreOffice есть только в этом образе, образ `api` его не содержит. Задания берутся из таблицы `jobs` в PostgreSQL (без брокера) по одному, без заданий — пауза 3 с. Деплой собирает образ вместе с `api` и `web`, а `pull` и `up -d` поднимают сервис вместе с остальными; после `/health` деплой проверяет, что `worker` запущен (`$DC ps --status running --services | grep -x worker`), иначе завершается ошибкой.
- **Одна реплика.** Сервис не масштабировать (`--scale worker=N` недопустим). При старте обработчик возвращает в очередь все задания `running`, прерванные перезапуском, а «одно уведомление на задание» проверяется без блокировки — оба правила рассчитаны на единственный обработчик. Перезапуск (`$DC restart worker`) безопасен: прерванное задание выполнится заново.
- Ограничения контейнера: `cpus: 1.0`, `mem_limit: 1g`, файловая система только для чтения, `/tmp` — tmpfs 384 МБ (временный профиль LibreOffice на каждый запуск и пачки ДИ; переполнение — ошибка задания, а не OOM-kill), `cap_drop: ALL`, `no-new-privileges`, `init: true` (python не PID 1, зависший `soffice.bin` после таймаута не остаётся зомби). Окружение своё, не как у `api`: `DATABASE_URL`, `SECRET_KEY` (обязателен для настроек приложения), `ENV`, `LOG_LEVEL`, `TIMEZONE` — без `ADMIN_*`; `soffice` получает только PATH, HOME, локаль и TMPDIR. Сеть — только `worker_db` (`internal: true`) вместе с `db`: без выхода в интернет и без доступа к `api` / `web`; `db` подключена и к ней, и к сети `default`. На VDS два обработчика (prod и staging) — до 2 ГБ памяти в сумме.
- Результаты — том `jobs_data` (`/data/jobs/<контур>/<id>.<ext>`, каталоги 0700, файлы 0600): пишет `worker`, на скачивание отдаёт `api`. Том монтируют оба сервиса под uid 10001; каталог `/data/jobs` с владельцем `app` есть в обоих образах, поэтому новый том получает владельца `app`, какой бы контейнер ни смонтировал его первым. Хранение — 7 дней после завершения: раз в час обработчик удаляет файлы с истёкшим сроком, после этого скачивание отвечает 410. **Без резервного копирования**: том не входит ни в дамп БД, ни в `evidence-backup`; потерянный результат формируется заново новым заданием. Формы ДИ хранятся в БД (`bytea`) и входят в дамп.
- Ручные операции: журнал — `$DC logs --tail=100 worker`; проверка LibreOffice — `$DC run --rm --no-deps worker soffice --version`. Сборка образа вручную (контекст — корень репозитория): `docker build -f infra/docker/worker.Dockerfile -t <префикс>/headcount-worker:<тег> .`, локально — `docker compose -f infra/docker-compose.yml build worker`.
- Откат на тег до спринта 29 — только вручную: образа `headcount-worker` для такого тега нет, и workflow отката упадёт на `pull`. На сервере записать тег в `release.env`, затем либо положить `docker-compose.prod.yml` из этого тега и выполнить `$DC pull` и `$DC up -d --remove-orphans` (worker будет удалён как лишний), либо остаться на текущем файле без worker: `$DC stop worker`, `$DC pull web api scheduler evidence-backup`, `$DC up -d web api scheduler evidence-backup`. Шаг `alembic upgrade head` пропустить: миграцию 0023 старый образ не знает, а её новые таблицы старому коду не мешают.

## Без GitHub Actions: раннер на Mac mini и выкатка скриптом (ADR-32)

- **Проверки PR.** `ci.yml` идёт на двух self-hosted раннерах GitHub на Mac разработчика (каталоги раннеров — в домашнем каталоге, по одному на экземпляр), метки `self-hosted, mac-mini`, службы launchd — `./svc.sh status|stop|start` в каталоге раннера. Раннер выбирает переменная репозитория `CI_RUNS_ON` = `["self-hosted","mac-mini"]`; пустая переменная возвращает `ubuntu-latest`. На Mac нужны Docker Desktop, Node 22, LibreOffice (`brew install --cask libreoffice`). Mac не должен засыпать, иначе PR ждут. Новый экземпляр раннера: распаковать runner в новый каталог, `./config.sh --url https://github.com/<владелец>/<репозиторий> --token <одноразовый токен из Settings → Actions → Runners> --labels mac-mini`, затем `./svc.sh install && ./svc.sh start`. Токен в файлы и чат не записывать.
- **Безопасность раннера.** Раннер постоянный и работает под пользователем разработчика, то есть видит его файлы, включая ключ выкатки в `~/.ssh/`. Поэтому:
  - репозиторий приватный, PR из форков `ci.yml` отправляет на `ubuntu-latest`, а не на Mac;
  - сторонних соавторов с правом записи нет;
  - при появлении соавторов раннер перенести под отдельного пользователя macOS без доступа к ключам.
- **Локальный прогон без GitHub:** `scripts/ci-local.sh [backend|frontend|e2e|all]` — те же шаги; PostgreSQL — `scripts/ci-postgres.sh`, контейнер удаляется с томом.
- **Выкатка staging:** `scripts/deploy-staging.sh [коммит]`. Коммит должен быть уже в GitHub. Образы собираются на сервере из `git archive` коммита, затем — миграции, `up -d`, `/health`, проверка `worker`. Остаются образы текущего и предыдущего тегов. Откат: на сервере вернуть `docker-compose.prod.yml.prev` и `release.env.prev`, затем `$DC up -d --remove-orphans` (миграции не откатываются). Автодеплой по push в `main` выключен в `deploy.yml`. Обязательна переменная `STAGING_SSH=user@host`; `STAGING_KEY=~/.ssh/<ключ выкатки>` — по желанию. `IMAGE_PREFIX` задаёт имена образов `<префикс>/headcount-*`: для образов, собранных на сервере, по умолчанию `localhost/headcount` (имя с реестром, которое не уходит на Docker Hub); для реестра — `ghcr.io/<владелец>`. Compose требует `IMAGE_PREFIX` (его пишет деплой в `release.env` вместе с `IMAGE_TAG`). Серверы, где образы уже называются `ghcr.io/<владелец>/headcount-*`, выкатывать с `IMAGE_PREFIX=ghcr.io/<владелец>`, чтобы имена не менялись; иначе после первой успешной выкатки удалить образы со старым префиксом вручную, оставив предыдущий тег для отката. Откат — вернуть вместе оба файла: `docker-compose.prod.yml.prev` и `release.env.prev` (старый compose содержит прежние имена образов, префикс из старого `release.env` ему не нужен).
