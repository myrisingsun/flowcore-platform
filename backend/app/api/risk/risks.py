"""Матрица рисков (спринт 17, FR-R-01…07, 12, 13): реестр, карточка, создание, правка,
оценка, статусы, мягкое удаление, массовые операции, флаги качества, журнал.
Чтение — любая роль, правка — admin и пользователь (ADR-22); контуры модуля — risk_module."""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    SORT_FIELDS,
    FlagKind,
    QCode,
    QKey,
    RiskAssessmentHintsOut,
    RiskAssessmentIn,
    RiskAssessmentOut,
    RiskBulkIn,
    RiskBulkOut,
    RiskCardOut,
    RiskCreateIn,
    RiskDeleteIn,
    RiskFlagOut,
    RiskJournalEntryOut,
    RiskLegalEntityOut,
    RiskListOut,
    RiskPatchIn,
    ZoneCode,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_matrix as svc

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Риск не найден в контуре"}}
CONFLICT = {409: {"description": "Риск удалён / нет опубликованной методологии"}}
IntList = Annotated[list[int] | None, Query(max_length=100)]
StrList = Annotated[list[QKey] | None, Query(max_length=100)]


def slice_filters(
    q: Annotated[str | None, Query(max_length=200, description="Поиск по тексту")] = None,
    source_id: IntList = None,
    category_id: IntList = None,
    status_id: IntList = None,
    origin_id: IntList = None,
    legal_entity_id: Annotated[
        list[int] | None,
        Query(max_length=100, description="Применим к юрлицу (без отметок — ко всем)"),
    ] = None,
    status_kind: Annotated[
        list[Literal["open", "in_progress", "accepted", "closed"]] | None, Query(max_length=4)
    ] = None,
    zone: Annotated[list[ZoneCode] | None, Query(max_length=4)] = None,
    priority: Annotated[list[QCode] | None, Query(max_length=25, description="Код «B4»")] = None,
    level: Annotated[list[int] | None, Query(max_length=5)] = None,
    probability: Annotated[list[QCode] | None, Query(max_length=5)] = None,
    consequence: Annotated[
        list[QCode] | None, Query(max_length=20, description="Код типа последствий")
    ] = None,
    owner: Annotated[str | None, Query(max_length=200, description="Текст владельца")] = None,
    owner_position_key: StrList = None,
    owner_vacant: Annotated[
        bool | None, Query(description="Владелец не назначен: должность без назначения")
    ] = None,
    owner_subdivision_id: IntList = None,
    process: Annotated[
        list[QCode] | None,
        Query(max_length=100, description="№ БП процесса (с подпроцессами)"),
    ] = None,
    flag: Annotated[list[FlagKind] | None, Query(max_length=3)] = None,
    has_flags: bool | None = None,
    no_plan: Annotated[
        bool | None, Query(description="Флаг «Нет плана»: нарушены правила зоны (FR-A-04)")
    ] = None,
    target_priority: Annotated[
        list[QCode] | None, Query(max_length=25, description="Код целевой оценки «A3»")
    ] = None,
    target_zone: Annotated[
        list[ZoneCode] | None, Query(max_length=4, description="Зона целевой оценки")
    ] = None,
) -> dict[str, Any]:
    """Фильтры реестра — общие для реестра, плоской выгрузки среза и срезов (S21)."""
    return dict(locals())


def registry_filters(
    filters: dict[str, Any] = Depends(slice_filters),
    deleted: Literal["exclude", "include", "only"] = "exclude",
    sort: Annotated[str, Query(pattern=rf"^-?({SORT_FIELDS})$")] = "code",
    limit: Annotated[int | None, Query(ge=1, le=1000)] = None,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> dict[str, Any]:
    """Параметры реестра (фильтры, сортировка, страница) — общие для GET /risks и плоской
    выгрузки среза (FR-E-06: число строк выгрузки = числу строк на экране)."""
    return {**filters, "deleted": deleted, "sort": sort, "limit": limit, "offset": offset}


@router.get("/risks", response_model=RiskListOut)
async def list_risks(
    filters: dict[str, Any] = Depends(registry_filters),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Реестр рисков (FR-R-01): поля v3, текущая оценка (код, балл, зона с цветом), целевая,
    флаги. Фильтры — query (повторяющиеся параметры = «или»), между разными — «и».
    deleted=only — удалённые. sort — поле, «-» — по убыванию; без limit — полный список."""
    return await svc.list_risks(session, contour, filters)


@router.post("/risks", response_model=RiskCardOut, status_code=201, responses=CONFLICT)
async def create_risk(
    body: RiskCreateIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый риск (FR-R-03): код R-NN — следующий после наибольшего в контуре; первая
    оценка — по активной методологии; статус «Открыт»."""
    code = await svc.create_risk(session, contour, body.model_dump(), user)
    return await svc.get_card(session, contour, code)


@router.post("/risks/bulk", response_model=RiskBulkOut, responses=CONFLICT)
async def bulk(
    body: RiskBulkIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Массовая смена владельца, статуса, применимости к юрлицам (FR-R-12) в одной
    транзакции; ошибка у любого риска — 422 со списком, ничего не меняется."""
    return await svc.bulk(session, contour, body.model_dump(exclude_unset=True), user)


@router.get("/risks/{code}", response_model=RiskCardOut, responses=NOT_FOUND)
async def get_risk(
    code: str, contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """Карточка риска (FR-R-02); удалённый риск тоже открывается (deleted=true)."""
    return await svc.get_card(session, contour, code)


@router.patch("/risks/{code}", response_model=RiskCardOut, responses={**NOT_FOUND, **CONFLICT})
async def patch_risk(
    code: str,
    body: RiskPatchIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правка полей, целевой оценки и статуса. «Принят» вне зелёной зоны без решения
    комитета и «Закрыт» без причины — 422. Пометки качества пересчитываются по тексту."""
    await svc.patch_risk(session, contour, code, body.model_dump(exclude_unset=True), user)
    return await svc.get_card(session, contour, code)


@router.delete("/risks/{code}", status_code=204, responses={**NOT_FOUND, **CONFLICT})
async def delete_risk(
    code: str,
    body: Annotated[RiskDeleteIn, Body()],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Мягкое удаление с обязательной причиной (тело запроса): риск скрыт из реестра,
    виден с deleted=only|include; код не переиспользуется."""
    await svc.delete_risk(session, contour, code, body.reason, user)
    return Response(status_code=204)


@router.post(
    "/risks/{code}/assessments",
    response_model=RiskAssessmentOut,
    status_code=201,
    responses={**NOT_FOUND, **CONFLICT},
)
async def add_assessment(
    code: str,
    body: RiskAssessmentIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Переоценка (FR-R-04): новая запись истории (канал ui) по активной версии методологии;
    типы последствий риска заменяются отмеченными. Прежние записи не меняются."""
    return await svc.add_assessment(session, contour, code, body.model_dump(), user)


@router.get("/risks/{code}/journal", response_model=list[RiskJournalEntryOut], responses=NOT_FOUND)
async def journal(
    code: str,
    limit: Annotated[int, Query(ge=1, le=5000)] = 1000,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Журнал риска и связанных объектов (записи комитета, вопросы, позиции чек-листа),
    новые сверху."""
    return await svc.journal(session, contour, code, limit)


@router.get("/assessment-hints", response_model=RiskAssessmentHintsOut, responses=CONFLICT)
async def assessment_hints(
    types: Annotated[list[QCode] | None, Query(max_length=20)] = None,
    level: Annotated[int | None, Query(ge=1, le=5)] = None,
    probability: Annotated[str | None, Query(pattern=r"^[A-Ea-e]$")] = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Подсказки оценки по активной методологии: критерии уровней по отмеченным типам
    (level — только этот уровень), шкала вероятности, пороги ФИН; preview — код, балл и зона
    при заданных уровне и вероятности."""
    return await svc.hints(session, contour, types or [], level, probability)


@router.get("/flags", response_model=list[RiskFlagOut])
async def list_flags(
    kind: FlagKind | None = None,
    entity: Annotated[str | None, Query(max_length=30)] = None,
    risk_code: Annotated[str | None, Query(max_length=10)] = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Открытые пометки качества контура (FR-R-07): риски, чек-лист, записи комитета,
    вопросы, методология. Пометка снимается правкой текста поля."""
    return await svc.list_flags(session, contour, kind, entity, risk_code)


@router.get("/legal-entities", response_model=list[RiskLegalEntityOut])
async def list_legal_entities(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """Юрлица контура по порядку (для применимости рисков и записей комитета)."""
    return await svc.list_legal_entities(session, contour)
