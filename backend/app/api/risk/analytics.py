"""Срезы и аналитика модуля рисков (спринт 21, FR-S-01…07, FR-E-07, FR-E-09): тепловая
карта, сводная, дашборд, список рисков ячейки, выгрузки срезов в Excel, сравнение снимков,
профиль юрлица и объекта, пакет к комитету, JSON «риски по процессам». Чтение — любая роль,
правка — admin и пользователь (ADR-22); контуры модуля — risk_module.

Параметры среза — mode (current — текущая оценка, target — целевая, snapshot — снимок),
snapshot_id (режим «снимок»; повтор — несколько снимков для измерения «снимок» сводной)
и фильтры реестра GET /risk/risks (без сортировки и страницы). Их можно хранить в URL
(FR-S-06): тот же URL даёт тот же срез."""

from dataclasses import dataclass
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes, require_read
from app.api.requests import xlsx_response
from app.api.risk.deps import risk_module
from app.api.risk.risks import slice_filters
from app.api.risk.schemas import (
    RiskDashboardOut,
    RiskHeatmapOut,
    RiskLegalEntityProfileOut,
    RiskObjectProfileOut,
    RiskPivotOut,
    RiskProcessesJsonOut,
    RiskSliceListOut,
    RiskSnapshotCompareOut,
    SliceCell,
    SliceDim,
    SliceMode,
)
from app.db.models import User
from app.db.session import get_session
from app.services import export, risk_package
from app.services import risk_analytics as svc

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Снимок / заседание / юрлицо / объект не найдены в контуре"}}
CONFLICT = {409: {"description": "Нет опубликованной методологии / у заседания нет снимка"}}
ZIP_MIME = "application/zip"


@dataclass
class SliceParams:
    mode: str
    snapshot_ids: list[int]
    filters: dict[str, Any]


def slice_params(
    mode: Annotated[
        SliceMode, Query(description="current — текущая, target — целевая, snapshot — снимок")
    ] = "current",
    snapshot_id: Annotated[
        list[int] | None,
        Query(max_length=svc.SNAPSHOTS_MAX, description="Снимок (режим snapshot)"),
    ] = None,
    filters: dict[str, Any] = Depends(slice_filters),
) -> SliceParams:
    return SliceParams(mode, list(snapshot_id or []), filters)


Cells = Annotated[
    list[SliceCell] | None,
    Query(max_length=2, description="Ячейка: «измерение:значение» (из cell ответа среза)"),
]
Page = Annotated[int | None, Query(ge=1, le=1000)]  # как у реестра GET /risk/risks


# ---------- тепловая карта, сводная, дашборд, список ----------


@router.get(
    "/analytics/heatmap", response_model=RiskHeatmapOut, responses={**NOT_FOUND, **CONFLICT}
)
async def heatmap(
    p: SliceParams = Depends(slice_params),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Тепловая карта 5×5 (FR-S-01): число и коды рисков в ячейке, зона ячейки по карте
    версии методологии (активной; в режиме снимка — версии снимка). Клик по ячейке — список:
    registry (реестр: priority / target_priority) или cell (GET /risk/analytics/risks)."""
    return await svc.heatmap(session, contour, p.mode, p.snapshot_ids, p.filters)


@router.get("/analytics/pivot", response_model=RiskPivotOut, responses={**NOT_FOUND, **CONFLICT})
async def pivot(
    rows: SliceDim,
    cols: SliceDim | None = None,
    p: SliceParams = Depends(slice_params),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Сводная «строки × колонки» (FR-S-02) по любым двум измерениям: число рисков, средний и
    максимальный балл, оранжевые и красные, просроченные мероприятия; итоги строк, колонок
    и общий. Измерение «снимок» — в режиме snapshot (несколько snapshot_id)."""
    return await svc.pivot_slice(session, contour, p.mode, p.snapshot_ids, p.filters, rows, cols)


@router.get(
    "/analytics/dashboard", response_model=RiskDashboardOut, responses={**NOT_FOUND, **CONFLICT}
)
async def dashboard(
    p: SliceParams = Depends(slice_params),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Дашборд (FR-S-03): всего и по зонам, без плана, просроченные мероприятия, открытые
    флаги и вопросы, топ-10 по баллу, концентрация владельцев (должность или текст владельца
    без ФИО), исполнение мероприятий по месяцам за 12 месяцев."""
    return await svc.dashboard(session, contour, p.mode, p.snapshot_ids, p.filters)


@router.get(
    "/analytics/risks", response_model=RiskSliceListOut, responses={**NOT_FOUND, **CONFLICT}
)
async def risks(
    cell: Cells = None,
    limit: Page = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    p: SliceParams = Depends(slice_params),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Список рисков ячейки любого среза: параметры среза и cell из ответа тепловой карты,
    сводной или дашборда."""
    return await svc.risks_list(
        session, contour, p.mode, p.snapshot_ids, p.filters, list(cell or []), limit, offset
    )


# ---------- выгрузки срезов (FR-S-07) ----------


@router.get("/analytics/heatmap.xlsx", response_class=Response, responses=NOT_FOUND)
async def heatmap_xlsx(
    p: SliceParams = Depends(slice_params),
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Тепловая карта в Excel: сетка с цветом зон и 25 ячеек (как на экране)."""
    return xlsx_response(
        await svc.heatmap_xlsx(session, contour, p.mode, p.snapshot_ids, p.filters, user)
    )


@router.get("/analytics/pivot.xlsx", response_class=Response, responses=NOT_FOUND)
async def pivot_xlsx(
    rows: SliceDim,
    cols: SliceDim | None = None,
    p: SliceParams = Depends(slice_params),
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Сводная в Excel: строки — как на экране, итоги; лист значений всех ячеек."""
    return xlsx_response(
        await svc.pivot_xlsx(session, contour, p.mode, p.snapshot_ids, p.filters, rows, cols, user)
    )


@router.get("/analytics/dashboard.xlsx", response_class=Response, responses=NOT_FOUND)
async def dashboard_xlsx(
    p: SliceParams = Depends(slice_params),
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Дашборд в Excel: показатели, топ-10, владельцы, исполнение по месяцам."""
    return xlsx_response(
        await svc.dashboard_xlsx(session, contour, p.mode, p.snapshot_ids, p.filters, user)
    )


@router.get("/analytics/risks.xlsx", response_class=Response, responses=NOT_FOUND)
async def risks_xlsx(
    cell: Cells = None,
    limit: Page = None,
    offset: Annotated[int, Query(ge=0)] = 0,
    p: SliceParams = Depends(slice_params),
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Список рисков ячейки в Excel: строк — как в ответе GET /risk/analytics/risks."""
    return xlsx_response(
        await svc.risks_xlsx(
            session, contour, p.mode, p.snapshot_ids, p.filters, list(cell or []), limit,
            offset, user,
        )
    )  # fmt: skip


# ---------- сравнение снимков, профили, процессы ----------


@router.get(
    "/analytics/snapshots/compare", response_model=RiskSnapshotCompareOut, responses=NOT_FOUND
)
async def compare(
    a: Annotated[int, Query(description="Снимок «было»")],
    b: Annotated[int, Query(description="Снимок «стало»")],
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Сравнение снимков (FR-S-04): матрица переходов зон 4×4, новые и исключённые риски,
    изменения оценки; выгрузка — GET /risk/exports/snapshots-compare.xlsx (та же функция)."""
    return await svc.compare(session, contour, a, b)


@router.get(
    "/analytics/legal-entities/{entity_id}",
    response_model=RiskLegalEntityProfileOut,
    responses={**NOT_FOUND, **CONFLICT},
)
async def legal_entity_profile(
    entity_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Профиль юрлица (FR-S-05): применимые риски (без отметок — для всех, с отметкой этого
    юрлица), их зоны и исполнение мероприятий по юрлицу; объекты юрлица."""
    return await svc.legal_entity_profile(session, contour, entity_id)


@router.get(
    "/analytics/objects/{object_id}",
    response_model=RiskObjectProfileOut,
    responses={**NOT_FOUND, **CONFLICT},
)
async def object_profile(
    object_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Профиль объекта — профиль его юрлица (единица среза — юрлицо, решение 10)."""
    return await svc.object_profile(session, contour, object_id)


@router.get("/analytics/processes.json", response_model=RiskProcessesJsonOut, responses=CONFLICT)
async def processes_json(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """«Риски по процессам» для витрины бизнес-архитектуры (FR-E-09), схема risk-processes/1:
    процессы и номера-разрывы, профиль с подпроцессами, прямые риски с текущей оценкой."""
    return await svc.processes_json(session, contour)


# ---------- пакет к комитету (FR-E-07) ----------


def _zip(payload: tuple[bytes, str]) -> Response:
    data, name = payload
    return Response(
        data, media_type=ZIP_MIME, headers={"Content-Disposition": export.content_disposition(name)}
    )


@router.get(
    "/committee/meetings/{meeting_id}/package.zip",
    response_class=Response,
    responses={**NOT_FOUND, **CONFLICT},
)
async def meeting_package(
    meeting_id: int,
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Пакет к комитету (ZIP) по снимку заседания: книга «v3+» на дату снимка, тепловая карта
    PDF, мероприятия с просрочками (xlsx), черновик протокола DOCX (смена зон с предыдущим
    снимком, записи K-NNN заседания, решения). Без ФИО."""
    return _zip(await risk_package.meeting_package(session, contour, meeting_id, user))


@router.get(
    "/snapshots/{snapshot_id}/package.zip",
    response_class=Response,
    responses={**NOT_FOUND, **CONFLICT},
)
async def snapshot_package(
    snapshot_id: int,
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Пакет к комитету по снимку (заседание — то, чей это снимок, если есть)."""
    return _zip(await risk_package.snapshot_package(session, contour, snapshot_id, user))
