"""Методология рисков (спринт 16, FR-M-01…12): версии, черновик, правка разделов, анализ
влияния, публикация, дифф, выгрузка. Чтение — любая роль, правка — admin и пользователь
(ADR-22); контуры модуля — risk_module."""

from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.requests import xlsx_response
from app.api.risk.deps import risk_module
from app.api.schemas import (
    RISK_LIST_MAX,
    RiskConsequenceLevelIn,
    RiskConsequenceTypeIn,
    RiskCriterionIn,
    RiskFinThresholdIn,
    RiskGradeIn,
    RiskGradeRuleIn,
    RiskMethodologyDiffOut,
    RiskMethodologyImpactOut,
    RiskMethodologyVersionBrief,
    RiskMethodologyVersionOut,
    RiskProbabilityIn,
    RiskPublishIn,
    RiskRatingIn,
    RiskZoneIn,
    RiskZoneMapCellIn,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_methodology as svc

admin = require_edit()
router = APIRouter(prefix="/methodology", dependencies=[Depends(require_edit_for_writes)])
CONFLICT = {409: {"description": "Версия не черновик / черновик уже есть / номер занят"}}


async def _out(session: AsyncSession, version: Any) -> dict[str, Any]:
    return await svc.version_out(session, version)


def _dump(items: list[Any]) -> list[dict[str, Any]]:
    return [i.model_dump() for i in items]


@router.get("/versions", response_model=list[RiskMethodologyVersionBrief])
async def list_versions(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """Версии методологии контура, новые сверху (черновик, опубликованная, архив)."""
    return await svc.list_versions(session, contour)


@router.get("/versions/{version_id}", response_model=RiskMethodologyVersionOut)
async def get_version(
    version_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Полная версия: шкалы, критерии, пороги ФИН, карта зон, зоны, грейды, правила,
    параметры рейтинга и предупреждения карты (полнота, монотонность — не запрет)."""
    return await _out(session, await svc.get_version(session, contour, version_id))


@router.get("/versions/{version_id}/export.xlsx", response_class=Response)
async def export_version(
    version_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Методология листами 0–2, 5 в структуре книги v3 (названия листов, шапки, расположение)."""
    return xlsx_response(await svc.export_xlsx(session, contour, version_id))


@router.post(
    "/drafts", response_model=RiskMethodologyVersionOut, status_code=201, responses=CONFLICT
)
async def create_draft(
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Черновик — копия активной опубликованной версии (все таблицы версии), номер — минорный
    +1. Второй черновик в контуре — 409."""
    return await _out(session, await svc.create_draft(session, contour, user))


@router.delete("/drafts/{version_id}", status_code=204, responses=CONFLICT)
async def delete_draft(
    version_id: int,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    await svc.delete_draft(session, contour, version_id, user)
    return Response(status_code=204)


@router.put(
    "/drafts/{version_id}/consequence-types",
    response_model=RiskMethodologyVersionOut,
    responses=CONFLICT,
)
async def put_types(
    version_id: int,
    body: Annotated[list[RiskConsequenceTypeIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Название, порядок, активность типов последствий (по коду; новых типов нет — 5×5)."""
    v = await svc.update_types(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/consequence-levels",
    response_model=RiskMethodologyVersionOut,
    responses=CONFLICT,
)
async def put_levels(
    version_id: int,
    body: Annotated[list[RiskConsequenceLevelIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Названия уровней последствий 1–5."""
    v = await svc.update_levels(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/criteria", response_model=RiskMethodologyVersionOut, responses=CONFLICT
)
async def put_criteria(
    version_id: int,
    body: Annotated[list[RiskCriterionIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Критерии ячеек «уровень × тип последствий» (перечисленные ячейки; остальные без
    изменений)."""
    v = await svc.update_criteria(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/fin-thresholds",
    response_model=RiskMethodologyVersionOut,
    responses=CONFLICT,
)
async def put_fin(
    version_id: int,
    body: Annotated[list[RiskFinThresholdIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Пороги ФИН по уровням, ₽ (Decimal, 2 знака): от / до, пусто — без границы."""
    v = await svc.update_fin(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/probability",
    response_model=RiskMethodologyVersionOut,
    responses=CONFLICT,
)
async def put_probability(
    version_id: int,
    body: Annotated[list[RiskProbabilityIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Шкала вероятности A–E: ранг (итоговые ранги — перестановка 1–5), определение, правило."""
    v = await svc.update_probability(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/zone-map/{code}",
    response_model=RiskMethodologyVersionOut,
    responses=CONFLICT,
)
async def put_cell(
    version_id: int,
    code: str,
    body: RiskZoneMapCellIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Зона ячейки карты («B4» -> код зоны версии). Предупреждения карты — в ответе."""
    v = await svc.update_cell(session, contour, version_id, code, body.zone_code, user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/zones", response_model=RiskMethodologyVersionOut, responses=CONFLICT
)
async def put_zones(
    version_id: int,
    body: Annotated[list[RiskZoneIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Зоны (по коду): стратегия, действия, периодичность, цвет, эскалация, требования."""
    v = await svc.update_zones(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/grades", response_model=RiskMethodologyVersionOut, responses=CONFLICT
)
async def put_grades(
    version_id: int,
    body: Annotated[list[RiskGradeIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Грейды по коду (новый код — добавляется): нормо-срок числом и единицей, текст, описание."""
    v = await svc.update_grades(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/rules", response_model=RiskMethodologyVersionOut, responses=CONFLICT
)
async def put_rules(
    version_id: int,
    body: Annotated[list[RiskGradeRuleIn], Body(max_length=RISK_LIST_MAX)],
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Правила реагирования списком целиком (порядок списка = номер правила); «кто
    реагирует» — текстом."""
    v = await svc.replace_rules(session, contour, version_id, _dump(body), user)
    return await _out(session, v)


@router.put(
    "/drafts/{version_id}/rating", response_model=RiskMethodologyVersionOut, responses=CONFLICT
)
async def put_rating(
    version_id: int,
    body: RiskRatingIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Параметры рейтинга объектов: база, делитель, коэффициенты объектов (юрлицо -> число)."""
    v = await svc.update_rating(session, contour, version_id, body.model_dump(), user)
    return await _out(session, v)


@router.get(
    "/drafts/{version_id}/impact", response_model=RiskMethodologyImpactOut, responses=CONFLICT
)
async def get_impact(
    version_id: int,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Анализ влияния: текущие оценки рисков контура, пересчитанные по черновику; в rows —
    риски с изменением кода, балла или зоны («было / стало»)."""
    return await svc.impact_out(session, contour, version_id)


@router.post(
    "/drafts/{version_id}/publish",
    response_model=RiskMethodologyVersionOut,
    responses=CONFLICT,
)
async def publish(
    version_id: int,
    body: RiskPublishIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Публикация в одной транзакции: черновик -> published, прежняя -> archived; рискам со
    сменой кода, балла или зоны — новая оценка (канал recalc, «пересчёт по методологии vX»),
    прежние оценки не меняются. Номер по умолчанию — номер черновика (минорный +1)."""
    v = await svc.publish(session, contour, version_id, body.model_dump(), user)
    return await _out(session, v)


@router.get("/diff", response_model=RiskMethodologyDiffOut)
async def diff(
    a: int = Query(description="id версии «было»"),
    b: int = Query(description="id версии «стало»"),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Дифф двух версий по ячейкам карты, шкалам, критериям, порогам, зонам, грейдам,
    правилам и параметрам рейтинга."""
    return await svc.diff(session, contour, a, b)
