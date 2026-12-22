import gc
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, Response

from app.api import health
from app.api.router import api_router
from app.core.config import get_settings
from app.core.errors import install_error_handlers
from app.core.logging import configure_logging, get_logger
from app.db.session import get_sessionmaker
from app.services.auth import ensure_admin

log = get_logger(__name__)
# не кэшируются ответы (в т.ч. ошибки и выгрузки): модуль рисков (ADR-09); процессы — поля
# владелец/менеджер/методолог могут содержать ФИО (pii.md); главная (сводка разделов);
# настройки интерфейса пользователя (/me/); поиск сотрудников для полей процесса — ФИО (ADR-14)
NO_STORE_PREFIXES = (
    "/api/v1/risk/",
    "/api/v1/processes",
    "/api/v1/home",
    "/api/v1/me/",
    "/api/v1/orgchart/people",
    "/api/v1/orgchart/positions-tree",
    "/api/v1/jobs",  # прогресс заданий и уведомления опрашиваются (спринт 29)
    "/api/v1/notifications",
    "/api/v1/legal",  # юридические должности, форма ДИ: тексты вводятся вручную (спринт 29)
    "/api/v1/admin/",  # управление пользователями: ФИО (спринт 32, ADR-22)
    "/api/v1/auth/",  # вход и /auth/me отдают своё ФИО (pii.md: ответы с ФИО — no-store)
    "/api/v1/imports/processes",  # отчёт загрузки перечня: названия процессов (ADR-23)
    "/api/v1/imports/fm",  # матрица и её шаблон: тексты матрицы могут содержать ФИО (ADR-43)
    "/api/v1/imports/examples",  # примеры загрузок (ADR-43)
    "/api/v1/requests/template.docx",  # форма запроса с названием и логотипом контура (ADR-43)
    "/api/v1/process-model",  # связи процессов: названия, примечания, внешние стороны (ADR-25)
    "/api/v1/positions",  # окно должности: названия контрольных точек (ADR-28)
)
# органиграмма с флагами ФИО / контактов (ADR-07, ADR-16) — no-store и в ошибках (401, 404)
PII_FLAGS = {"with_names", "with_contacts"}


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    configure_logging(settings.LOG_LEVEL)
    try:
        async with get_sessionmaker()() as session:
            await ensure_admin(session, settings)
    except Exception as exc:  # БД может быть ещё недоступна: /health должен отвечать
        log.warning("startup_admin_check_failed", extra={"error_type": type(exc).__name__})
    yield


def create_app() -> FastAPI:
    app = FastAPI(title="Расчёт численности Застройщика", version="0.1.0", lifespan=lifespan)
    install_error_handlers(app)

    @app.middleware("http")
    async def access_log(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        start = time.perf_counter()
        response = await call_next(request)
        if request.url.path.startswith(NO_STORE_PREFIXES) or (
            request.url.path == "/api/v1/orgchart" and PII_FLAGS & request.query_params.keys()
        ):
            response.headers["Cache-Control"] = "no-store"
        log.info(
            "request",
            extra={
                "method": request.method,
                "path": request.url.path,
                "status": response.status_code,
                "duration_ms": round((time.perf_counter() - start) * 1000, 1),
            },
        )
        return response

    app.include_router(health.router)  # /health, /ready
    app.include_router(api_router)  # /api/v1/... (Caddy проксирует только /api/*)
    return app


app = create_app()
# объекты, созданные при импорте (модули, схемы, маршруты), живут до конца процесса:
# полные сборки мусора их больше не обходят (иначе ответ на десятки тысяч записей платил
# десятки миллисекунд за обход сотен тысяч объектов приложения)
gc.freeze()
