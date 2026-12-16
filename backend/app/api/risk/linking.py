"""Увязка рисков с процессами, оргструктурой и юрлицами (спринт 19): должности и
назначения, досопоставление, связи риска, панель процесса, срезы по подразделениям.
Чтение — любая роль, правка — admin и пользователь (ADR-22); контуры модуля — risk_module.

ПДн (ADR-07): ответы — должности и признак «назначен / вакансия», без ФИО."""

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Path, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    DB_ID_MAX,
    AssignmentSource,
    QKey,
    RiskAliasOut,
    RiskAssignmentIn,
    RiskAssignmentOut,
    RiskAssignmentPatch,
    RiskCardOut,
    RiskGradeRuleRowOut,
    RiskLegalEntityLinksIn,
    RiskLinkingReportOut,
    RiskMatchEntityIn,
    RiskMatchPositionIn,
    RiskPositionRefOut,
    RiskPositionRiskOut,
    RiskProcessesIn,
    RiskProcessPanelOut,
    RiskProcessProfileOut,
    RiskRelinkResultOut,
    RiskRulePositionsIn,
    RiskSlicesOut,
    RiskVndLinksIn,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_linking as svc
from app.services import risk_matrix, risk_registers
from app.services.risk_common import risk_by_code

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Не найдено в контуре"}}
CONFLICT = {409: {"description": "Конфликт (назначение из оргструктуры, риск удалён)"}}
Id = Annotated[int, Path(ge=1, le=DB_ID_MAX)]


# ---------- должности и назначения ----------


@router.get("/positions", response_model=list[RiskPositionRefOut])
async def list_positions(
    q: Annotated[str | None, Query(max_length=200, description="Поиск по названию")] = None,
    limit: Annotated[int, Query(ge=1, le=1000)] = 200,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Должности контура для выбора владельца, контроля и «кто реагирует»: место в
    оргструктуре и признак «назначен» (без сотрудника)."""
    return await svc.list_positions(session, contour, q, limit)


@router.get("/positions/{key:path}/risks", response_model=list[RiskPositionRiskOut])
async def position_risks(
    key: Annotated[str, Path(min_length=1, max_length=500)],
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Риски должности (ключ — как в оргструктуре): владелец, контроль, ответственный за
    мероприятие. Только неудалённые риски; без ФИО."""
    return await svc.position_risks(session, contour, key)


@router.get("/assignments", response_model=list[RiskAssignmentOut])
async def list_assignments(
    position_key: QKey | None = None,
    active: bool | None = None,
    source: AssignmentSource | None = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Назначения на должности (история): active=true — действующие сегодня."""
    return await svc.list_assignments(session, contour, position_key, active, source)


@router.post("/assignments", response_model=RiskAssignmentOut, status_code=201)
async def create_assignment(
    body: RiskAssignmentIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Ручное назначение на должность (источник manual). Владение рисками должности
    переходит к действующему назначению: в карточке риска меняется признак «назначен»."""
    return await svc.create_assignment(session, contour, body.model_dump(), user)


@router.patch(
    "/assignments/{assignment_id}",
    response_model=RiskAssignmentOut,
    responses={**NOT_FOUND, **CONFLICT},
)
async def patch_assignment(
    assignment_id: Id,
    body: RiskAssignmentPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Даты и комментарий (закрыть назначение — ended_on); сотрудник — только у ручного."""
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_assignment(session, contour, assignment_id, data, user)


@router.delete("/assignments/{assignment_id}", status_code=204, responses={**NOT_FOUND, **CONFLICT})
async def delete_assignment(
    assignment_id: Id,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удаление ошибочного ручного назначения; из оргструктуры — 409 (закрыть датой)."""
    await svc.delete_assignment(session, contour, assignment_id, user)
    return Response(status_code=204)


# ---------- досопоставление ----------


@router.get("/linking/report", response_model=RiskLinkingReportOut)
async def linking_report(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    """Несопоставленное: владельцы, контроль, «кто реагирует» правил, процессы-разрывы,
    юрлица записей комитета — по тексту, с рисками/правилами и кандидатами-должностями;
    сводка ссылок колонки V (ВНД и процессы)."""
    return await svc.report(session, contour)


@router.post("/linking/match", response_model=RiskRelinkResultOut, responses=NOT_FOUND)
async def match_position(
    body: RiskMatchPositionIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Массовое сопоставление группы отчёта (group_id — к исходному тексту, даже если
    в отчёте он маскирован) или текста без ФИО с должностью последней оргструктуры (или
    «внешней ролью»): ко всем рискам (владелец без должности, недостающий контроль)
    и правилам с этим текстом; сохраняется для повторных загрузок; ручной выбор не
    меняется; журнал — change_log (risk_linking, risk, risk_grade_rule)."""
    return await svc.match_position(
        session, contour, body.text, body.group_id, body.position_key, user
    )


@router.post("/linking/match-legal-entity", response_model=RiskRelinkResultOut, responses=NOT_FOUND)
async def match_legal_entity(
    body: RiskMatchEntityIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Сопоставление группы отчёта или текста «Объект (юрлицо)» записей комитета
    с юрлицом контура."""
    return await svc.match_legal_entity(
        session, contour, body.text, body.group_id, body.legal_entity_id, user
    )


@router.post("/linking/relink", response_model=RiskRelinkResultOut)
async def relink(
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Досопоставить однозначное (выполняется и после загрузок книги, оргструктуры,
    перечня процессов); ручной выбор не меняется."""
    return await svc.relink_now(session, contour, user)


@router.get("/linking/aliases", response_model=list[RiskAliasOut])
async def list_aliases(
    contour: str = Depends(risk_module), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """Журнал досопоставления: текст -> должность / внешняя роль / юрлицо."""
    return await svc.list_aliases(session, contour)


@router.delete("/linking/aliases/{alias_id}", status_code=204, responses=NOT_FOUND)
async def delete_alias(
    alias_id: Id,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Удалить сопоставление: выбранные должности рисков остаются, автосвязи правил
    пересчитываются."""
    await svc.delete_alias(session, contour, alias_id, user)
    return Response(status_code=204)


# ---------- связи риска ----------


@router.put(
    "/risks/{code}/processes", response_model=RiskCardOut, responses={**NOT_FOUND, **CONFLICT}
)
async def put_processes(
    code: str,
    body: RiskProcessesIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Процессы риска (n:m, список заменяет текущий); номер вне перечня — «разрыв»."""
    risk = await risk_by_code(session, contour, code, alive=True)
    await svc.put_risk_processes(session, contour, risk, body.numbers, user)
    return await risk_matrix.get_card(session, contour, risk.code)


@router.put("/risks/{code}/vnd", response_model=RiskCardOut, responses={**NOT_FOUND, **CONFLICT})
async def put_vnd(
    code: str,
    body: RiskVndLinksIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """ВНД риска (n:m, список заменяет текущий)."""
    risk = await risk_by_code(session, contour, code, alive=True)
    await svc.put_risk_vnd(session, contour, risk, body.vnd_ids, user)
    return await risk_matrix.get_card(session, contour, risk.code)


@router.put(
    "/risks/{code}/legal-entities",
    response_model=RiskCardOut,
    responses={**NOT_FOUND, **CONFLICT},
)
async def put_legal_entities(
    code: str,
    body: RiskLegalEntityLinksIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Применимость к юрлицам — только исключения: пустой список — все юрлица."""
    risk = await risk_by_code(session, contour, code, alive=True)
    await svc.put_risk_legal_entities(session, contour, risk, body.legal_entity_ids, user)
    return await risk_matrix.get_card(session, contour, risk.code)


@router.put(
    "/grade-rules/{rule_no}/positions",
    response_model=RiskGradeRuleRowOut,
    responses={**NOT_FOUND, 409: {"description": "Нет опубликованной методологии"}},
)
async def put_rule_positions(
    rule_no: int,
    body: RiskRulePositionsIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Должности «кто реагирует» правила (список заменяет текущий; выбранные вручную —
    ручные связи, автосопоставление их не снимает)."""
    await svc.put_rule_positions(session, contour, rule_no, body.position_keys, user)
    rules = await risk_registers.list_rules(session, contour, {})
    return next(r for r in rules if r["rule_no"] == rule_no)


# ---------- процессы и срезы ----------


@router.get("/processes", response_model=list[RiskProcessProfileOut])
async def process_profiles(
    with_empty: bool = False,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Профиль риска процессов (по порядку перечня; номера вне перечня — «разрыв»):
    риски процесса и подпроцессов по зонам. with_empty — и процессы без рисков."""
    return await svc.process_profiles(session, contour, with_empty)


@router.get("/processes/{number}/risks", response_model=RiskProcessPanelOut, responses=NOT_FOUND)
async def process_risks(
    number: Annotated[str, Path(max_length=50)],
    descendants: bool = False,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Риски процесса (панель процесса) и профиль: по зонам, средний и максимальный балл,
    топ-5 по баллу; descendants — с подпроцессами."""
    return await svc.process_risks(session, contour, number, descendants)


@router.get("/slices/subdivisions", response_model=RiskSlicesOut)
async def subdivision_slices(
    role: Literal["owner", "control"] = "owner",
    tree: Literal["org", "summary"] = "org",
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Риски по должностям владельца или контроля с агрегацией вверх по дереву
    подразделений (org — департамент → блок, summary — бизнес-юнит → подразделение)."""
    return await svc.subdivision_slices(session, contour, role, tree)
