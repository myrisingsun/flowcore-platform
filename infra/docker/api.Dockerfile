# Образ API. Контекст сборки — корень репозитория:
#   docker build -f infra/docker/api.Dockerfile .
# syntax=docker/dockerfile:1

FROM python:3.12-slim AS builder
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
WORKDIR /build
# Ставим только зависимости из [project].dependencies (слой кэшируется, пока pyproject не менялся)
COPY backend/pyproject.toml ./
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml','rb'))['project']['dependencies']))" > requirements.txt \
    && pip install -r requirements.txt

FROM python:3.12-slim AS runtime
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app \
    PATH="/opt/venv/bin:$PATH"
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app
COPY --from=builder /opt/venv /opt/venv
WORKDIR /app
# backend/: app, alembic, alembic.ini, templates
COPY --chown=app:app backend/ /app/
# Справочники для `python -m app.cli load-seed /app/seed`
COPY --chown=app:app docs/seed/ /app/seed/
# Каталог тома доказательств рисков: новый именованный том наследует владельца app и права
# 0700 (файлы приложение создаёт с 0600)
RUN mkdir -p /data/risk-evidence && chown app:app /data/risk-evidence \
    && chmod 700 /data/risk-evidence
# Каталог тома результатов заданий jobs_data (ADR-18): тот же владелец и права, что в образе
# worker, — какой из контейнеров первым смонтирует новый том, владелец будет app
RUN mkdir -p /data/jobs && chown app:app /data/jobs && chmod 700 /data/jobs
# Бэкап тома доказательств (сервис evidence-backup в docker-compose.prod.yml)
COPY --chmod=0755 infra/docker/evidence-backup.sh /usr/local/bin/evidence-backup
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
