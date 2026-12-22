<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/flowcore-dark.png">
    <img src="docs/brand/flowcore-light.png" alt="FlowCore — Process &amp; Risk Management" width="440">
  </picture>
</p>

# FlowCore — Process & Risk Management

[Русский](#русский) · [English](#english)

---

## Русский

FlowCore — веб-сервис для HR- и процессной функции организации: расчёт целевой численности, процессы, риски и оргструктура в одном месте. Интерфейс — на русском.

### Что умеет

- **Расчёт численности.** Параметры нового объекта → целевая численность по должностям; нормативы, драйверы и параметры — справочники в БД; история запросов, версии расчёта, срезы и сравнение.
- **Перечень и карта процессов.** Загрузка перечня из Excel, карточка процесса, ручные правки с историей, карта процессов в PDF и Excel, оценки зрелости и ИТ.
- **Процессная модель.** Схема связей процессов, контрольные точки, условия и сценарии, справочники документов и внешних сторон, PDF модели; раздел «Владельцы процессов».
- **Схемы процессов.** Файл BPMN (просмотр в браузере) или PDF в карточке процесса.
- **Риски.** Методология и карта зон, реестр рисков и мероприятий, срезы, комитет, выгрузка в Excel, напоминания и дайджест.
- **Органиграмма.** Оргструктура из Excel, дерево с численностью, PDF в браузере.
- **Документы.** Пакет документов по расчёту (Word / Excel), должностные инструкции в DOCX / PDF через очередь заданий.
- **Два контура.** «Застройщик» и «Управляющая компания» (УК; названия задаёт администратор) — данные и роли каждого контура раздельны; роли «Администратор», «Пользователь», «Гость».
- **Начало работы.** Страница с порядком заполнения контура и описанием модулей; у каждой загрузки — пример с вымышленными данными, у загрузок из Excel и формы запроса — и шаблон.
- **Демо-набор.** Вымышленная организация для показа: администратор заполняет оба контура в «Настройки сервиса» → «Данные сервиса» (на сервере с флагом `ALLOW_DATA_RESET=true`).

Руководство пользователя — [docs/user-guide.md](docs/user-guide.md), требования и архитектура — [docs/README.md](docs/README.md) и [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Стек

- Backend: Python 3.12, FastAPI, SQLAlchemy 2 (async), Alembic, PostgreSQL 16; расчётное ядро — чистые функции на `Decimal`.
- Обработчик заданий: тот же код + LibreOffice Writer (DOCX → PDF).
- Frontend: React 18, TypeScript, Vite, TanStack Query; PDF — svg2pdf.js + jsPDF в браузере; BPMN — bpmn-js.
- Инфраструктура: Docker Compose, Caddy (TLS, статика, прокси API), GitHub Actions.

### Быстрый старт (локально)

Нужны Docker с Compose.

```sh
cp infra/.env.example infra/.env
# в infra/.env задайте POSTGRES_PASSWORD, SECRET_KEY, ADMIN_LOGIN и ADMIN_PASSWORD
docker compose -f infra/docker-compose.yml up -d --build
docker compose -f infra/docker-compose.yml exec api alembic upgrade head
docker compose -f infra/docker-compose.yml restart api
docker compose -f infra/docker-compose.yml exec api python -m app.cli load-seed /app/seed
```

- Интерфейс: http://localhost:5173, API: http://localhost:8000 (`/health`).
- Администратор сервиса создаётся при старте `api` из `ADMIN_LOGIN` / `ADMIN_PASSWORD`, если в БД ещё нет ни одного пользователя. На новой БД таблиц до миграций нет, поэтому после `alembic upgrade head` нужен `restart api`. Другой способ — `python -m app.cli create-user --login <логин> --role admin` (пароль запрашивается интерактивно).
- `load-seed` загружает справочники расчёта (`docs/seed`, в контейнере — `/app/seed`) в контур «Застройщик»; другой контур — `--contour mc`.
- Роли из командной строки: `python -m app.cli grant-role | revoke-role` (подробности — `python -m app.cli --help`).

### Развёртывание

Подробно — [infra/README.md](infra/README.md): два окружения (prod и staging) на одном сервере, Caddy с TLS, бэкапы БД и тома доказательств, обработчик заданий. Восстановление из бэкапа — [docs/ops/restore.md](docs/ops/restore.md). Подготовка чистого сервера:

1. Секреты репозитория GitHub для `deploy.yml`: `VDS_HOST`, `VDS_USER`, `VDS_SSH_KEY` (SSH-доступ к серверу) и `GHCR_READ_TOKEN` (чтение образов из GitHub Container Registry, `read:packages`).
2. На сервере создать каталоги `/srv/headcount/staging`, `/srv/headcount/prod`, `/srv/backups/staging`, `/srv/backups/prod`.
3. В каждом `/srv/headcount/<env>/` создать `.env` по образцу `infra/.env.example` (права 600; значения — только на сервере): `ENV`, `COOKIE_SECURE=true`, `POSTGRES_PASSWORD`, `SECRET_KEY`, `ADMIN_LOGIN`, `ADMIN_PASSWORD`, `DOMAIN`, `TLS_MODE`, `HSTS_VALUE`, `HTTP_PORT`, `HTTPS_PORT`, `HTTPS_PORT_SUFFIX`, `BACKUP_DIR`. Для staging — `ENV=staging`, `HTTP_PORT=8080`, `HTTPS_PORT=8443`, `HTTPS_PORT_SUFFIX=:8443`, `BACKUP_DIR=/srv/backups/staging`; для prod — `ENV=prod`, порты 80 и 443, `BACKUP_DIR=/srv/backups/prod`.
4. Выкатка: тег `vX.Y.Z` → сборка образов и деплой prod (`deploy.yml`); ручной запуск `deploy.yml` — деплой или откат уже собранного тега на staging или prod; staging без GitHub Actions — `scripts/deploy-staging.sh [коммит]` (`STAGING_SSH=<пользователь>@<сервер>`, `STAGING_KEY` — по желанию), образы собираются на сервере. Деплой пишет в `release.env` тег и `IMAGE_PREFIX` — префикс имён образов, обязательный для `docker-compose.prod.yml`: `ghcr.io/<владелец>` для образов из реестра (`deploy.yml`), `localhost/headcount` для собранных на сервере (по умолчанию в `deploy-staging.sh`). Миграции применяются до запуска `api`, поэтому администратор из `.env` создаётся при первом старте.
5. После первой выкатки — однократно загрузить справочники: `$DC run --rm api python -m app.cli load-seed /app/seed` (`$DC` — см. «Ручные операции» в `infra/README.md`).

Адрес сервера, реестр образов и ключи задаются только переменными окружения и секретами репозитория.

### Тесты

```sh
cd backend
pip install -e ".[dev]"
pytest tests/unit tests/golden                    # без БД
TEST_DATABASE_URL=postgresql+asyncpg://… pytest   # полный набор; без переменной тесты API пропускаются

cd ../frontend
npm ci
npm test                                          # Vitest
npm run test:e2e                                  # Playwright (браузер: npx playwright install chromium)

cd ..
scripts/ci-local.sh all   # те же проверки, что в CI: ruff, mypy, pytest на временном PostgreSQL в Docker, eslint, tsc, vitest, build, e2e
```

Эталонные кейсы расчёта — `docs/tests/golden`: расхождение с эталоном считается дефектом кода. Защитный тест `backend/tests/unit/test_public_tree_clean.py` проверяет, что в репозитории нет реальных названий организаций, ФИО, адресов и PDF.

### Структура

| Каталог | Содержимое |
|---|---|
| `backend/` | API (FastAPI), расчётное ядро `app/domain/calc`, миграции Alembic, шаблоны документов, демо-набор `app/demo`, тесты |
| `frontend/` | SPA (React + TypeScript), токены дизайн-кода `src/styles/tokens.css`, тесты Vitest и Playwright |
| `infra/` | Docker Compose (локально и на сервере), Caddyfile, Dockerfile образов |
| `docs/` | Требования, архитектура и решения (ADR), руководство пользователя, дизайн-код, seed, эталоны |
| `scripts/` | Локальный прогон CI, PostgreSQL для тестов, выкатка staging |
| `tools/` | Генераторы эталонов и шаблонов, сканер публичного дерева |
| `.github/workflows/` | CI и деплой |

### Лицензия

Все права защищены. Использование и разработка — только по отдельному договору с правообладателем. Сторонние компоненты (шрифты Open Sans — SIL OFL 1.1, зависимости) — на условиях своих лицензий. См. [LICENSE](LICENSE).

---

## English

FlowCore is a web service for an organization's HR and process office: target headcount calculation, business processes, risks and the org chart in one place. The user interface is in Russian.

### Features

- **Headcount calculation.** New site parameters → target headcount per position; norms, drivers and parameters are database reference data; request history, calculation versions, slices and comparison.
- **Process list and map.** Process list import from Excel, process card, manual edits with history, process map to PDF and Excel, maturity and IT assessments.
- **Process model.** Process flow diagram, control points, conditions and scenarios, document and external party dictionaries, model PDF; "Process owners" section.
- **Process diagrams.** A BPMN file (rendered in the browser) or a PDF attached to the process card.
- **Risks.** Methodology and zone map, risk and action register, snapshots, risk committee, Excel export, reminders and digest.
- **Org chart.** Org structure from Excel, tree with headcount, PDF generated in the browser.
- **Documents.** Calculation document package (Word / Excel), job descriptions in DOCX / PDF via a job queue.
- **Two contours.** "Developer" and "Management company" (names are set by the administrator) — data and roles are separated per contour; roles: Administrator, User, Guest.
- **Getting started.** A page with the order for filling a contour and a description of each module; every upload has an example with fictional data, and Excel uploads and the request form also have a template.
- **Demo set.** A fictional organization for demonstrations: the administrator fills both contours in "Service settings" → "Service data" (on a server with `ALLOW_DATA_RESET=true`).

User guide (Russian) — [docs/user-guide.md](docs/user-guide.md); requirements and architecture — [docs/README.md](docs/README.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### Stack

- Backend: Python 3.12, FastAPI, SQLAlchemy 2 (async), Alembic, PostgreSQL 16; the calculation core is pure functions on `Decimal`.
- Job worker: the same code plus LibreOffice Writer (DOCX → PDF).
- Frontend: React 18, TypeScript, Vite, TanStack Query; PDF via svg2pdf.js + jsPDF in the browser; BPMN via bpmn-js.
- Infrastructure: Docker Compose, Caddy (TLS, static files, API proxy), GitHub Actions.

### Quick start (local)

Requires Docker with Compose.

```sh
cp infra/.env.example infra/.env
# in infra/.env set POSTGRES_PASSWORD, SECRET_KEY, ADMIN_LOGIN and ADMIN_PASSWORD
docker compose -f infra/docker-compose.yml up -d --build
docker compose -f infra/docker-compose.yml exec api alembic upgrade head
docker compose -f infra/docker-compose.yml restart api
docker compose -f infra/docker-compose.yml exec api python -m app.cli load-seed /app/seed
```

- UI: http://localhost:5173, API: http://localhost:8000 (`/health`).
- The service administrator is created when `api` starts, from `ADMIN_LOGIN` / `ADMIN_PASSWORD`, if the database has no users yet. A fresh database has no tables before the migrations, hence `restart api` after `alembic upgrade head`. Alternatively: `python -m app.cli create-user --login <login> --role admin` (the password is prompted for).
- `load-seed` loads the calculation reference data (`docs/seed`, `/app/seed` in the container) into the "Developer" contour; use `--contour mc` for the other one.
- Roles from the command line: `python -m app.cli grant-role | revoke-role` (see `python -m app.cli --help`).

### Deployment

Details — [infra/README.md](infra/README.md) (Russian): two environments (prod and staging) on one server, Caddy with TLS, database and evidence volume backups, the job worker. Restoring from backup — [docs/ops/restore.md](docs/ops/restore.md). Preparing a clean server:

1. GitHub repository secrets for `deploy.yml`: `VDS_HOST`, `VDS_USER`, `VDS_SSH_KEY` (SSH access to the server) and `GHCR_READ_TOKEN` (pulling images from GitHub Container Registry, `read:packages`).
2. On the server, create `/srv/headcount/staging`, `/srv/headcount/prod`, `/srv/backups/staging`, `/srv/backups/prod`.
3. In each `/srv/headcount/<env>/` create `.env` from `infra/.env.example` (mode 600; values live only on the server): `ENV`, `COOKIE_SECURE=true`, `POSTGRES_PASSWORD`, `SECRET_KEY`, `ADMIN_LOGIN`, `ADMIN_PASSWORD`, `DOMAIN`, `TLS_MODE`, `HSTS_VALUE`, `HTTP_PORT`, `HTTPS_PORT`, `HTTPS_PORT_SUFFIX`, `BACKUP_DIR`. Staging: `ENV=staging`, `HTTP_PORT=8080`, `HTTPS_PORT=8443`, `HTTPS_PORT_SUFFIX=:8443`, `BACKUP_DIR=/srv/backups/staging`; prod: `ENV=prod`, ports 80 and 443, `BACKUP_DIR=/srv/backups/prod`.
4. Rollout: a `vX.Y.Z` tag → image build and prod deployment (`deploy.yml`); a manual `deploy.yml` run deploys or rolls back an already built tag to staging or prod; staging without GitHub Actions — `scripts/deploy-staging.sh [commit]` (`STAGING_SSH=<user>@<server>`, optional `STAGING_KEY`), images are built on the server. The deployment writes the tag and `IMAGE_PREFIX` to `release.env`; the prefix is required by `docker-compose.prod.yml`: `ghcr.io/<owner>` for registry images (`deploy.yml`), `localhost/headcount` for server-built images (the `deploy-staging.sh` default). Migrations run before `api` starts, so the administrator from `.env` is created on first start.
5. After the first rollout, load the reference data once: `$DC run --rm api python -m app.cli load-seed /app/seed` (`$DC` — see "Ручные операции" in `infra/README.md`).

The server address, image registry and keys come only from environment variables and repository secrets.

### Tests

```sh
cd backend
pip install -e ".[dev]"
pytest tests/unit tests/golden                    # no database needed
TEST_DATABASE_URL=postgresql+asyncpg://… pytest   # full suite; API tests are skipped without the variable

cd ../frontend
npm ci
npm test                                          # Vitest
npm run test:e2e                                  # Playwright (browser: npx playwright install chromium)

cd ..
scripts/ci-local.sh all   # the same checks as CI: ruff, mypy, pytest on a temporary PostgreSQL in Docker, eslint, tsc, vitest, build, e2e
```

Golden calculation cases live in `docs/tests/golden`: any mismatch is a code defect. The guard test `backend/tests/unit/test_public_tree_clean.py` checks that the repository contains no real organization names, personal names, addresses or PDFs.

### Repository layout

| Directory | Contents |
|---|---|
| `backend/` | API (FastAPI), calculation core `app/domain/calc`, Alembic migrations, document templates, demo set `app/demo`, tests |
| `frontend/` | SPA (React + TypeScript), design tokens `src/styles/tokens.css`, Vitest and Playwright tests |
| `infra/` | Docker Compose (local and server), Caddyfile, image Dockerfiles |
| `docs/` | Requirements, architecture and decisions (ADR), user guide, design code, seed, golden cases |
| `scripts/` | Local CI run, PostgreSQL for tests, staging rollout |
| `tools/` | Golden and template generators, public tree scanner |
| `.github/workflows/` | CI and deployment |

### License

All rights reserved. Use and development only under a separate agreement with the rights holder. Third-party components (Open Sans fonts — SIL OFL 1.1, dependencies) remain under their own licenses. See [LICENSE](LICENSE).
