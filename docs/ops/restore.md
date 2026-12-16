# Резервное копирование и восстановление

Действует для окружений `staging` и `prod` на VDS. Все команды выполняются под пользователем `deploy` (вход по SSH-ключу). Значения секретов в инструкции не приводятся: они лежат в `/srv/headcount/<env>/.env`.

Обозначения: `<env>` — `staging` или `prod`; контейнеры называются `headcount-<env>-db-1`, `headcount-<env>-backup-1`, `headcount-<env>-evidence-backup-1`, `headcount-<env>-api-1`. Команды с `$DC` выполняются из каталога окружения:

```bash
cd /srv/headcount/<env>
DC="docker compose -p headcount-<env> --env-file .env --env-file release.env -f docker-compose.prod.yml"
```

Бюджет полного восстановления (БД + файлы доказательств) — **не более 30 минут** (`docs/risk/REQUIREMENTS.md`, §10 «Надёжность»).

## Как устроены бэкапы

- Сервис `backup` (образ `prodrigestivill/postgres-backup-local:16`) делает `pg_dump` ежедневно в 02:00 (UTC сервера).
- Хранение: 30 ежедневных копий (`BACKUP_KEEP_DAYS=30`) плюс копия «последняя»; только текущие недельная и месячная (`BACKUP_KEEP_WEEKS=0`, `BACKUP_KEEP_MONTHS=0` в `infra/docker-compose.prod.yml` — предыдущие удаляются).
- Каталог на хосте: `/srv/backups/<env>/` с подкаталогами `daily/`, `last/`, `weekly/`, `monthly/`. Ссылка `headcount-latest.sql.gz` в каждом указывает на свежий файл.
- Бэкап содержит все данные БД, **включая ФИО из оргструктуры** (`org_rows`), и не шифруется. Каталог доступен только пользователю `deploy`; копировать файлы за пределы сервера (в РФ) без согласования нельзя.
- Том `jobs_data` (результаты заданий очереди — пакеты ДИ, ADR-18) не бэкапится: после восстановления без него (новый сервер, пересозданный том) выполненные задания на скачивание отвечают 410 «Результат удалён» — пакет формируется новым заданием.

Внеплановый бэкап:

```bash
docker exec headcount-<env>-backup-1 /backup.sh
ls -la /srv/backups/<env>/last/
```

## Бэкап доказательств

- Файлы доказательств мероприятий рисков лежат в томе `risk_evidence` (`headcount-<env>_risk_evidence`, в контейнере `/data/risk-evidence/<контур>/<uuid>`; владелец uid 10001, каталоги 0700, файлы 0600). В бэкап БД они не входят: имена файлов, ключи `storage_key` и `sha256` — в таблице `risk.action_evidence`, содержимое — только в томе.
- Сервис `evidence-backup` (образ `headcount-api`, скрипт `evidence-backup`, uid 10001, том подключён только для чтения, без сети и привилегий) ежедневно в **02:30 UTC** — через 30 минут после бэкапа БД — пишет архив `evidence-ГГГГММДД-ЧЧММСС.tar.gz` (время UTC); недописанные `*.tmp` в архив не попадают.
- Каталог на хосте: `/srv/backups/<env>/evidence/` (владелец uid 10001, права 0700; создаёт одноразовый сервис `evidence-backup-init` при каждом `up`), архивы 0600, ссылка `evidence-latest.tar.gz` — на свежий архив. Хранение 30 дней: архивы старше удаляются после очередного бэкапа.
- Пользователь `deploy` читает каталог только через контейнер (`docker exec headcount-<env>-evidence-backup-1 ls -la /backup`); внутри контейнера каталог — `/backup`.
- Архив содержит файлы доказательств, **в которых могут быть ФИО и другие ПДн** (сканы актов, приказов, протоколов), и не шифруется. Обращение — как с бэкапом БД: доступ только `deploy`, копировать за пределы сервера (в РФ) без согласования нельзя.
- Согласованность с БД: архив файлов делается после дампа БД той же ночи, поэтому для пары «дамп за дату D + архив за дату D» каждой записи `action_evidence` соответствует файл, кроме файлов, удалённых в окне 02:00–02:30. Лишние файлы в архиве (загружены после дампа) после восстановления — «сироты», их убирает `risk-evidence-gc`.

Внеплановый бэкап (например, перед восстановлением или обновлением):

```bash
docker exec headcount-<env>-evidence-backup-1 evidence-backup
docker exec headcount-<env>-evidence-backup-1 ls -la /backup
```

Скрипт печатает имя архива, число файлов и размер; код возврата не 0 — бэкап не создан. Журнал ежедневных запусков: `docker logs --since 48h headcount-<env>-evidence-backup-1`.

Внимание: внеплановый архив становится `evidence-latest.tar.gz`. Для восстановления после сбоя выбирайте архив по дате явно (см. ниже).

## Перед очисткой данных

Очистка (S49, ADR-38) — кнопки «Очистить данные» и «Очистить и заполнить примером» в настройках сервиса. Она стирает данные обоих контуров (оргструктура, процессы, заявки и расчёты, риски, журнал изменений), файлы результатов заданий (том `jobs_data`) и доказательств (том `risk_evidence`) и загружает конфигурацию расчёта из seed. Пользователи, настройки сервиса, логотипы и фото сохраняются. Действие необратимо. Выполняет только администратор сервиса и только при флаге сервера `ALLOW_DATA_RESET=true` — на prod флаг не задаётся.

1. Внеплановые бэкапы БД и файлов доказательств:
   ```bash
   docker exec headcount-<env>-backup-1 /backup.sh
   docker exec headcount-<env>-evidence-backup-1 evidence-backup
   ```
2. Включить флаг: в `/srv/headcount/<env>/.env` строка `ALLOW_DATA_RESET=true`, затем из каталога окружения `$DC up -d` (пересоздаются `api` и `scheduler`).
3. Очистить в интерфейсе. Пока есть задания очереди в работе, очистка отвечает 409 — дождаться их окончания.
4. Выключить флаг: `ALLOW_DATA_RESET=false` (или удалить строку) и снова `$DC up -d`.

Вернуть данные после ошибочной очистки — раздел «Восстановление после сбоя (БД + том доказательств)» с бэкапами шага 1.

## Проверочное восстановление (не затрагивает рабочую БД)

Делается ежеквартально и после изменений схемы. Восстановление идёт в отдельную временную БД `headcount_restore` внутри того же сервера PostgreSQL.

```bash
DB=headcount-<env>-db-1
P="docker exec -i $DB psql -U headcount -v ON_ERROR_STOP=1 -tA"

$P -d postgres -c "DROP DATABASE IF EXISTS headcount_restore"
$P -d postgres -c "CREATE DATABASE headcount_restore"
zcat /srv/backups/<env>/last/headcount-latest.sql.gz | $P -d headcount_restore -q -f -
```

Сверка с рабочей БД: число строк в таблицах `users`, `positions`, `drivers`, `settings`, `org_rows`, `requests`, `calc_versions`, `calc_results`, `change_log`, версия миграции (`select version_num from alembic_version`) и число пользовательских триггеров (`select count(*) from pg_trigger where not tgisinternal`; должно быть 2 — защита `calc_versions` и `calc_results` от изменения).

После сверки удалить временную БД:

```bash
$P -d postgres -c "DROP DATABASE headcount_restore"
```

## Проверочное восстановление файлов (не затрагивает рабочий том)

Делается вместе с проверочным восстановлением БД: архив распаковывается во временный каталог `/backup/.restore-check` (на хосте `/srv/backups/<env>/evidence/.restore-check`, тот же владелец и права 0700), рабочий том `risk_evidence` не монтируется на запись и не меняется. Ориентир по времени — 5–10 минут.

1. Свежая согласованная пара: внеплановые бэкапы БД, затем файлов, затем загрузка дампа во временную БД `headcount_restore` (раздел выше, БД пока не удалять):
   ```bash
   docker exec headcount-<env>-backup-1 /backup.sh
   docker exec headcount-<env>-evidence-backup-1 evidence-backup
   ```
2. Распаковать архив во временный каталог и снять список «контур ключ sha256» (каталог удаляется в той же команде):
   ```bash
   time docker exec headcount-<env>-evidence-backup-1 sh -c '
     set -e; R=/backup/.restore-check; rm -rf "$R"; mkdir "$R"
     tar -xzf /backup/evidence-latest.tar.gz -C "$R"; cd "$R"
     find . -type f ! -name "*.tmp" -exec sha256sum {} + |
       sed -E "s#^([0-9a-f]+)  \./([^/]+)/(.+)\$#\2 \3 \1#"
     cd /; rm -rf "$R"' | LC_ALL=C sort > /tmp/evidence-files.txt
   ```
3. Список из восстановленной БД и число записей-файлов по контурам:
   ```bash
   P="docker exec -i headcount-<env>-db-1 psql -U headcount -v ON_ERROR_STOP=1 -tA"
   $P -d headcount_restore -c "select contour, count(*) from risk.action_evidence where kind = 'file' group by contour order by 1"
   $P -d headcount_restore -F ' ' -c "select contour, storage_key, sha256 from risk.action_evidence where kind = 'file'" | LC_ALL=C sort > /tmp/evidence-db.txt
   ```
4. Сверка:
   ```bash
   wc -l /tmp/evidence-db.txt /tmp/evidence-files.txt
   diff /tmp/evidence-db.txt /tmp/evidence-files.txt && echo "Файлы совпадают с БД"
   rm /tmp/evidence-db.txt /tmp/evidence-files.txt
   ```
   Ожидается полное совпадение (число строк = числу записей `action_evidence` с `kind = 'file'`, совпадают ключи и `sha256`). Строки `<` (запись есть, файла нет или другой хеш) — дефект бэкапа, разобрать до закрытия проверки. Строки `>` (файл без записи) допустимы, только если между двумя бэкапами шла загрузка; на восстановленной системе их уберёт `risk-evidence-gc`.
5. Удалить временную БД (`DROP DATABASE headcount_restore`, см. выше) и убедиться, что временного каталога нет: `docker exec headcount-<env>-evidence-backup-1 ls -la /backup`.

Файлы содержат только uuid и хеши (без имён файлов и ФИО), но всё равно удаляются сразу после сверки.

## Восстановление после сбоя (БД + том доказательств)

Порядок: **сначала БД, затем файлы** из архива той же ночи, затем проверка сирот. Бюджет — 30 минут: остановка и снимок текущего состояния ~5 мин, БД ~5 мин, файлы ~5–10 мин (зависит от объёма тома), проверки ~5 мин.

1. Если БД и том ещё читаются — внеплановые бэкапы текущего состояния (`/backup.sh` и `evidence-backup`, см. выше). Запомнить имена архивов: после этого `evidence-latest.tar.gz` указывает на них, а не на ночной архив.
2. Остановить приложение и всё, что пишет в том или БД: `$DC stop web api scheduler worker evidence-backup`.
3. Восстановить БД — шаги 2–4 раздела «Восстановление рабочей БД» ниже, дамп `daily/headcount-<ГГГГММДД>.sql.gz` за дату D.
4. Выбрать архив файлов той же ночи D (первый архив после 02:00 UTC даты D):
   ```bash
   $DC run --rm --no-deps evidence-backup ls -la /backup
   ```
5. Восстановить файлы в рабочий том — поверх текущего содержимого (недостающие файлы возвращаются, совпадающие перезаписываются, ничего не удаляется). Используется контейнер `api` (uid 10001): если том `headcount-<env>_risk_evidence` утрачен или удалён, он создаётся заново с владельцем приложения и правами 0700.
   ```bash
   $DC run --rm --no-deps -v /srv/backups/<env>/evidence:/backup:ro api sh -c '
     tar -xzf /backup/evidence-<ГГГГММДД-ЧЧММСС>.tar.gz -C /data/risk-evidence &&
     find /data/risk-evidence -type f ! -name "*.tmp" | wc -l'
   ```
   Если том повреждён и его нужно пересоздать: `$DC rm -f api scheduler evidence-backup && docker volume rm headcount-<env>_risk_evidence`, затем команда выше.
6. Проверить сирот (файлы без записи в восстановленной БД — загружены после дампа или удалены из БД) и удалить их:
   ```bash
   $DC run --rm --no-deps api python -m app.cli risk-evidence-gc --dry-run
   $DC run --rm --no-deps api python -m app.cli risk-evidence-gc
   ```
   Записи без файлов `risk-evidence-gc` не показывает — их выявляет сверка рабочего тома с рабочей БД (после gc ожидается полное совпадение):
   ```bash
   $DC run --rm --no-deps -T api sh -c '
     cd /data/risk-evidence && find . -type f ! -name "*.tmp" -exec sha256sum {} + |
       sed -E "s#^([0-9a-f]+)  \./([^/]+)/(.+)\$#\2 \3 \1#"' | LC_ALL=C sort > /tmp/evidence-files.txt
   docker exec -i headcount-<env>-db-1 psql -U headcount -d headcount -tA -F ' ' -c "select contour, storage_key, sha256 from risk.action_evidence where kind = 'file'" | LC_ALL=C sort > /tmp/evidence-db.txt
   diff /tmp/evidence-db.txt /tmp/evidence-files.txt && echo "Том совпадает с БД"; rm /tmp/evidence-db.txt /tmp/evidence-files.txt
   ```
   Строки `<` — записи, чьих файлов нет в архиве (файл удалён в окне 02:00–02:30 между дампом и архивом либо выбран архив не той ночи); у таких мероприятий доказательство нужно загрузить заново.
7. Запустить всё: `$DC up -d`. Проверить `GET /health`, вход, открыть 2–3 мероприятия с доказательствами и скачать файлы.

## Восстановление рабочей БД после сбоя

Внимание: рабочая БД будет заменена содержимым бэкапа; изменения после момента бэкапа теряются. Перед началом сделайте внеплановый бэкап текущего состояния, если БД ещё читается.

1. Остановить приложение: `docker compose -p headcount-<env> stop api web worker` (worker держит соединение с БД — без остановки `DROP DATABASE` не пройдёт).
2. Пересоздать БД:
   ```bash
   P="docker exec -i headcount-<env>-db-1 psql -U headcount -v ON_ERROR_STOP=1 -tA"
   $P -d postgres -c "DROP DATABASE headcount"
   $P -d postgres -c "CREATE DATABASE headcount"
   ```
3. Загрузить бэкап: `zcat /srv/backups/<env>/daily/headcount-<ГГГГММДД>.sql.gz | $P -d headcount -q -f -`
4. Проверить версию миграции; если бэкап старше текущего релиза — применить миграции: запуск деплоя нужного тега или `docker compose -p headcount-<env> run --rm api alembic upgrade head`.
5. Запустить приложение: `docker compose -p headcount-<env> up -d`.
6. Проверить `GET /health`, вход администратором, наличие запросов и версий расчёта.

## Результат проверки на staging (29.09.2026)

| Показатель | Значение |
|---|---|
| Размер бэкапа | ≈ 108 КБ (сжатый) |
| Время создания | менее 1 с |
| Время восстановления во временную БД | 1 с |
| Таблицы, строки, миграция `0004`, триггеры | совпали с рабочей БД |
| Версии расчёта в проверенной БД | 0 — на момент проверки запросы ещё не создавались |

Критерий «восстановление ≤ 30 мин» выполнен с большим запасом. **Проверку с данными расчётов** (версии и результаты) нужно повторить, когда на staging появятся запросы и версии расчёта.

## Результат проверки на staging (ДД.ММ.ГГГГ) — БД и файлы доказательств

Заполняется после проверочного восстановления (разделы «Проверочное восстановление» и «Проверочное восстановление файлов»).

| Показатель | Значение |
|---|---|
| Тег релиза, миграция (`alembic_version`) | `main` после PR #34 (спринт 22), `0018` |
| Размер дампа БД / время создания | ≈ 288 КБ (сжатый) / < 1 с |
| Время восстановления БД во временную БД | 4 с |
| Таблицы, строки, триггеры — совпали с рабочей БД | да (users, positions, requests, calc_versions, change_log, org_rows, risk.*; триггеров 3) |
| Записей `action_evidence` с `kind = 'file'` (по контурам) | 0 — данных модуля рисков на staging ещё нет |
| Размер архива файлов / число файлов в архиве / время создания | 107 Б / 0 / < 1 с |
| Время распаковки во временный каталог и сверки | < 1 с |
| `diff` «БД ↔ файлы» (ключи и `sha256`) | совпали (оба списка пустые) |
| Права: каталог `evidence/` 0700 (uid 10001), архивы 0600 | да |
| `risk-evidence-gc --dry-run` на рабочем окружении (сирот / `*.tmp`) | не запускался — файлов нет |
| Ночной запуск `evidence-backup` в 02:30 UTC (по `docker logs`) | проверить 18.10.2026 |
| Суммарное время (БД + файлы) ≤ 30 мин | да, 8 с |
| Проверил | Claude Code, 17.10.2026 |

**Ограничение проверки 17.10.2026:** в контуре УК на staging ещё не загружена книга v3 и нет доказательств, поэтому сверка файлов прошла на пустом наборе. Повторить проверку (разделы выше) после пилотного комитета — когда появятся риски, мероприятия и хотя бы один файл доказательства.

## TLS-сертификат

Режим задаётся `TLS_MODE` в `/srv/headcount/<env>/.env` (см. `infra/README.md`). При `acme_ip` сервис получает у Let's Encrypt доверенный сертификат на IP-адрес: срок около 6 дней, Caddy продлевает его сам заранее; нужны открытые порты 80 и 443.

Проверить издателя и срок:

```bash
echo | openssl s_client -connect <IP>:443 2>/dev/null | openssl x509 -noout -issuer -enddate
docker logs --since 24h headcount-<env>-web-1 2>&1 | grep -iE "certificate|obtain|renew|error" | tail
```

Если продление не проходит (в логах `web` ошибки ACME, срок подходит к концу): временно вернуть `TLS_MODE=internal` и перезапустить `web` (`docker compose -p headcount-<env> --env-file .env --env-file release.env -f docker-compose.prod.yml up -d web`) — сервис останется доступен по HTTPS с предупреждением браузера. Запасной вариант без домена — `TLS_MODE=acme`, `DOMAIN=<ip-через-дефисы>.sslip.io` (обычный сертификат на 90 дней).
