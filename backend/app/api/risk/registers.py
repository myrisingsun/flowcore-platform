"""Вопросы калибровки (FR-R-08), чек-лист и правила реагирования со связями с рисками
(FR-R-11): чтение — любая роль, правка — admin и пользователь (ADR-22); контуры модуля —
risk_module."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_edit, require_edit_for_writes
from app.api.risk.deps import risk_module
from app.api.risk.schemas import (
    QCode,
    QuestionStatus,
    RiskChecklistItemOut,
    RiskChecklistItemPatch,
    RiskGradeRuleRowOut,
    RiskLinksIn,
    RiskQuestionOut,
    RiskQuestionPatch,
)
from app.db.models import User
from app.db.session import get_session
from app.services import risk_registers as svc

admin = require_edit()
router = APIRouter(dependencies=[Depends(require_edit_for_writes)])
NOT_FOUND = {404: {"description": "Не найдено в контуре"}}
IntList = Annotated[list[int] | None, Query(max_length=100)]
Grades = Annotated[list[QCode] | None, Query(max_length=10)]
Search = Annotated[str | None, Query(max_length=200)]
Code = Annotated[str | None, Query(max_length=10)]


# ---------- вопросы калибровки ----------


@router.get("/questions", response_model=list[RiskQuestionOut])
async def list_questions(
    status: QuestionStatus | None = None,
    risk_code: Code = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Вопросы калибровки: статус, адресат, ответ, связанные риски."""
    return await svc.list_questions(session, contour, status, risk_code)


@router.patch("/questions/{number}", response_model=RiskQuestionOut, responses=NOT_FOUND)
async def patch_question(
    number: int,
    body: RiskQuestionPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Статус, адресат, ответ и дата; risk_codes заменяет связи. Переоценка связанного
    риска — POST /risk/risks/{code}/assessments."""
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_question(session, contour, number, data, user)


# ---------- чек-лист ----------


@router.get("/checklist", response_model=list[RiskChecklistItemOut])
async def list_checklist(
    grade: Grades = None,
    area_id: IntList = None,
    category_id: IntList = None,
    risk_code: Code = None,
    q: Search = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Объектовый чек-лист по номеру с фильтрами и связанными рисками."""
    filters = {"grade": grade, "area_id": area_id, "category_id": category_id,
               "risk_code": risk_code, "q": q}  # fmt: skip
    return await svc.list_checklist(session, contour, filters)


@router.patch("/checklist/{number}", response_model=RiskChecklistItemOut, responses=NOT_FOUND)
async def patch_item(
    number: int,
    body: RiskChecklistItemPatch,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    data = body.model_dump(exclude_unset=True)
    return await svc.patch_item(session, contour, number, data, user)


@router.put("/checklist/{number}/risks", response_model=RiskChecklistItemOut, responses=NOT_FOUND)
async def put_item_risks(
    number: int,
    body: RiskLinksIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Связанные риски позиции (список заменяет текущий)."""
    return await svc.put_item_risks(session, contour, number, body.risk_codes, user)


# ---------- правила реагирования ----------


@router.get("/grade-rules", response_model=list[RiskGradeRuleRowOut])
async def list_rules(
    grade: Grades = None,
    source: Annotated[str | None, Query(max_length=300)] = None,
    risk_code: Code = None,
    q: Search = None,
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Правила реагирования активной версии методологии и связанные риски."""
    filters = {"grade": grade, "source": source, "risk_code": risk_code, "q": q}
    return await svc.list_rules(session, contour, filters)


@router.put("/grade-rules/{rule_no}/risks", response_model=RiskGradeRuleRowOut, responses=NOT_FOUND)
async def put_rule_risks(
    rule_no: int,
    body: RiskLinksIn,
    user: User = Depends(admin),
    contour: str = Depends(risk_module),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Связанные риски правила (список заменяет текущий); текст правила — в черновике
    методологии."""
    return await svc.put_rule_risks(session, contour, rule_no, body.risk_codes, user)
