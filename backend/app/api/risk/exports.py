"""Выгрузки модуля рисков (спринт 18, FR-E-01…06, 08): книга «v3+», обратная загрузка
с диффом и выборочным применением, плоские выгрузки (срез, мероприятия, сравнение снимков),
паспорт риска DOCX. Чтение — любая роль, правка — admin и пользователь (ADR-22);
контуры модуля — risk_module."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Query, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes, require_read
from app.api.imports import _read
from app.api.requests import xlsx_response
from app.api.risk.deps import risk_module
from app.api.risk.risks import registry_filters
from app.api.risk.schemas import (
    ActionOrigin,
    ActionStatus,
    QKey,
    RiskCode,
    RiskReimportApplyIn,
    RiskReimportApplyOut,
    RiskReimportOut,
    ZoneCode,
)
from app.db.models import User
from app.db.session import get_session
from app.services import export, risk_export, risk_reimport
from app.services.documents import DOCX_MIME
from app.services.risk_common import risk_code

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Риск / снимок / версия / загрузка не найдены в контуре"}}
CONFLICT = {409: {"description": "Нет опубликованной методологии / данные изменились"}}
IntList = Annotated[list[int] | None, Query(max_length=100)]


@router.get("/exports/v3.xlsx", response_class=Response, responses={**NOT_FOUND, **CONFLICT})
async def export_v3(
    snapshot_id: Annotated[int | None, Query(description="Снимок; без него — текущее")] = None,
    version_id: Annotated[
        int | None, Query(description="Версия методологии листов 0–2, 5 и формул")
    ] = None,
    legal_entity_id: Annotated[
        list[int] | None,
        Query(max_length=100, description="Применим к юрлицу (без отметок — ко всем)"),
    ] = None,
    zone: Annotated[list[ZoneCode] | None, Query(max_length=4)] = None,
    owner: Annotated[str | None, Query(max_length=200, description="Текст владельца")] = None,
    owner_position_key: Annotated[list[QKey] | None, Query(max_length=100)] = None,
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Книга «v3+» (FR-E-01…03): листы 0–10 структуры v3 (колонки, порядок, ID; N/O/P,
    зона комитета, сводка и итоги листа 7 — формулы), 11 «Мероприятия», 12 «Увязка»,
    13 «История оценок». Параметры: снимок или текущее состояние, версия методологии
    (по умолчанию — снимка или активная), фильтр по юрлицу, зоне, владельцу. Маркер выгрузки
    — в свойствах книги, метаданные — в журнале и risk.exports."""
    params = risk_export.ExportParams(
        snapshot_id=snapshot_id,
        version_id=version_id,
        legal_entity_id=legal_entity_id or [],
        zone=list(zone or []),
        owner=(owner or "").strip() or None,
        owner_position_key=owner_position_key or [],
    )
    return xlsx_response(await risk_export.export_book(session, contour, params, user))


@router.post(
    "/exports/reimport",
    response_model=RiskReimportOut,
    status_code=201,
    responses=CONFLICT,
)
async def reimport(
    file: Annotated[UploadFile, File()],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Обратная загрузка выгрузки «v3+» (.xlsx ≤ 10 МБ) — дифф без применения: новые риски,
    изменённые поля и оценки, мероприятия; конфликты — поле изменено и в файле, и в сервисе
    после выгрузки. Файл без маркера выгрузки этого контура — 422 (книга v3 — через импорт)."""
    data = await _read(file)
    rec = await risk_reimport.reimport(session, contour, file.filename or "", data, user)
    return await risk_reimport.reimport_out(session, rec)


@router.post(
    "/exports/reimport/{reimport_id}/apply",
    response_model=RiskReimportApplyOut,
    responses={**NOT_FOUND, **CONFLICT},
)
async def apply_reimport(
    reimport_id: int,
    body: RiskReimportApplyIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Выборочное применение элементов диффа в одной транзакции: оценка из файла — новая
    запись истории (канал file), правки — в журнал с пометкой «из файла». Повторное
    применение и изменение данных после проверки файла — 409."""
    return await risk_reimport.apply(session, contour, reimport_id, body.items, user)


@router.get("/exports/registry.xlsx", response_class=Response)
async def registry_xlsx(
    filters: dict[str, Any] = Depends(registry_filters),
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Срез реестра (FR-E-06) с теми же параметрами, что GET /risk/risks: строк — столько же,
    сколько в ответе реестра (с limit/offset — страница экрана)."""
    return xlsx_response(await risk_export.registry_xlsx(session, contour, filters, user))


@router.get("/exports/actions.xlsx", response_class=Response)
async def actions_xlsx(
    status: Annotated[list[ActionStatus] | None, Query(max_length=5)] = None,
    origin: Annotated[list[ActionOrigin] | None, Query(max_length=4)] = None,
    risk: Annotated[list[RiskCode] | None, Query(max_length=100)] = None,
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Реестр мероприятий (FR-E-06): фильтры по статусу, происхождению, риску."""
    codes = [risk_code(c) for c in risk or []]
    return xlsx_response(
        await risk_export.actions_xlsx(
            session, contour, list(status or []), list(origin or []), codes, user
        )
    )


@router.get("/exports/snapshots-compare.xlsx", response_class=Response, responses=NOT_FOUND)
async def snapshots_compare_xlsx(
    a: Annotated[int, Query(description="Снимок «было»")],
    b: Annotated[int, Query(description="Снимок «стало»")],
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Сравнение двух снимков (FR-E-06): строка на каждый риск из любого снимка — приоритет,
    балл, зона в обоих и вид изменения."""
    return xlsx_response(await risk_export.snapshots_compare_xlsx(session, contour, a, b, user))


@router.get("/risks/{code}/passport.docx", response_class=Response, responses=NOT_FOUND)
async def passport(
    code: str,
    user: User = Depends(require_read),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Паспорт риска (FR-E-08, DOCX): описание, текущая и целевая оценка, история оценок,
    мероприятия и их статус, KRI — для рассылки владельцу."""
    data, name = await risk_export.passport_docx(session, contour, code, user)
    return Response(
        data,
        media_type=DOCX_MIME,
        headers={"Content-Disposition": export.content_disposition(name)},
    )
