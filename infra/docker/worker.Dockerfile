# Образ worker (спринт 29, ADR-18): обработчик очереди заданий `python -m app.cli jobs-worker`
# с LibreOffice Writer (DOCX → PDF). Та же база, те же зависимости Python и тот же пользователь
# app (uid/gid 10001), что в api.Dockerfile: результаты на томе jobs_data пишет worker, а
# читает api. Стадию builder держать такой же, как в api.Dockerfile. Контекст сборки — корень
# репозитория:
#   docker build -f infra/docker/worker.Dockerfile .
# syntax=docker/dockerfile:1

FROM python:3.15-slim AS builder
ENV PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
WORKDIR /build
# Ставим только зависимости из [project].dependencies (слой кэшируется, пока pyproject не менялся)
COPY backend/pyproject.toml ./
RUN python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml','rb'))['project']['dependencies']))" > requirements.txt \
    && pip install -r requirements.txt

FROM python:3.15-slim AS runtime
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONPATH=/app \
    PATH="/opt/venv/bin:$PATH"
# LibreOffice Writer без графического интерфейса и шрифты: DejaVu — кириллица, Liberation —
# метрики Times New Roman / Arial (вёрстка PDF как в DOCX). Слой до кода приложения — кэшируется
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        libreoffice-writer-nogui fonts-dejavu-core fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
# Open Sans формы ДИ по умолчанию (дизайн-код, лицензия OFL; те же файлы, что у fpdf2 в
# backend/templates/fonts) — системным шрифтом для LibreOffice, иначе PDF набирается запасным
COPY backend/templates/fonts/ /usr/local/share/fonts/open-sans/
RUN fc-cache -f /usr/local/share/fonts
RUN groupadd --system --gid 10001 app \
    && useradd --system --uid 10001 --gid app --no-create-home --shell /usr/sbin/nologin app
COPY --from=builder /opt/venv /opt/venv
WORKDIR /app
# backend/: app, templates (форма ДИ по умолчанию jd_default.docx)
COPY --chown=app:app backend/ /app/
# Каталог тома результатов заданий: новый именованный том наследует владельца app и права
# 0700 (файлы обработчик создаёт с 0600); тот же каталог есть в образе api
RUN mkdir -p /data/jobs && chown app:app /data/jobs && chmod 700 /data/jobs
USER app
CMD ["python", "-m", "app.cli", "jobs-worker"]
