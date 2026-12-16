"""Реестры при матрице рисков (спринт 17): вопросы калибровки (FR-R-08), объектовый
чек-лист и правила реагирования (FR-R-11) со связями с рисками n:m.

Связи задаются списком кодов R-NN, который заменяет текущий: каждое добавление и снятие
пишется в журнал риска (entity risk, поле checklist_items / grade_rules / questions).
Правка самих записей — в журнал объекта (risk_checklist / risk_question, ключ — номер).
Правила реагирования версионируются с методологией: текст правится в черновике методологии,
здесь — только связи с рисками (по номеру правила)."""

from collections import defaultdict
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db import risk_models as rm
from app.db.base import Base
from app.db.models import User
from app.domain.risk import code_number, mask_person_names
from app.services.risk_common import (
    Journal,
    active_methodology,
    refresh_flags,
    risks_by_codes,
)
from app.services.risk_common import risk_code as norm_code
from app.services.risk_linking import rule_positions

QUESTION_NOT_FOUND = "Вопрос калибровки не найден"
ITEM_NOT_FOUND = "Позиция чек-листа не найдена"
RULE_NOT_FOUND = "Правило реагирования не найдено в активной версии методологии"
QUESTION_FIELDS = ("status", "addressee", "answer", "answered_on")
QUESTION_FLAGS = {"question": "question", "addressee": "addressee", "answer": "answer"}
ITEM_FIELDS = (
    "grade_code",
    "norm_term",
    "area_id",
    "violation_group",
    "violation",
    "category_id",
    "legal_basis",
    "update_note",
)
ITEM_FLAGS = {"violation": "violation", "legal_basis": "legal_basis", "update_note": "update_note"}


def _clean(data: dict[str, Any]) -> dict[str, Any]:
    return {k: (v.strip() or None) if isinstance(v, str) else v for k, v in data.items()}


async def _links(
    session: AsyncSession, contour: str, model: type[Base], left: str
) -> dict[Any, list[str]]:
    """Ключ объекта -> коды неудалённых рисков (по номеру)."""
    col = getattr(model, left)
    rows = await session.execute(
        select(col, rm.Risk.code)
        .join(rm.Risk, rm.Risk.id == model.risk_id)  # type: ignore[attr-defined]
        .where(model.contour == contour, rm.Risk.deleted_at.is_(None))  # type: ignore[attr-defined]
    )
    out: dict[Any, list[str]] = defaultdict(list)
    for key, code in rows.all():
        out[key].append(code)
    for codes in out.values():
        codes.sort(key=code_number)
    return out


async def _replace_links(
    session: AsyncSession,
    contour: str,
    model: type[Base],
    left: str,
    key: Any,
    codes: list[str],
    label: str,
    jr: Journal,
    field: str,
) -> None:
    """Связи объекта с рисками = codes; по записи журнала риска на каждое изменение."""
    wanted = await risks_by_codes(session, contour, codes) if codes else {}
    col = getattr(model, left)
    rows = await session.execute(
        select(rm.Risk)
        .join(model, model.risk_id == rm.Risk.id)  # type: ignore[attr-defined]
        .where(
            model.contour == contour,  # type: ignore[attr-defined]
            col == key,
            rm.Risk.deleted_at.is_(None),  # связи удалённых рисков не трогаются
        )
    )
    existing = {r.code: r for r in rows.scalars()}
    for code in existing.keys() - wanted.keys():
        await session.execute(
            delete(model).where(
                model.contour == contour,  # type: ignore[attr-defined]
                col == key,
                model.risk_id == existing[code].id,  # type: ignore[attr-defined]
            )
        )
        jr.add("risk", code, field, label, None, "связь снята")
    for code in wanted.keys() - existing.keys():
        session.add(model(**{left: key, "risk_id": wanted[code].id, "contour": contour}))
        jr.add("risk", code, field, None, label, "связь добавлена")


# ---------- вопросы калибровки ----------


async def _flag_kinds(session: AsyncSession, contour: str, entity: str) -> dict[str, list[str]]:
    rows = await session.execute(
        select(rm.DataQualityFlag.entity_key, rm.DataQualityFlag.kind).where(
            rm.DataQualityFlag.contour == contour, rm.DataQualityFlag.entity == entity
        )
    )
    out: dict[str, list[str]] = defaultdict(list)
    for key, kind in rows.all():
        if kind not in out[key]:
            out[key].append(kind)
    return out


async def list_questions(
    session: AsyncSession, contour: str, status: str | None, risk_code: str | None
) -> list[dict[str, Any]]:
    stmt = select(rm.CalibrationQuestion).where(rm.CalibrationQuestion.contour == contour)
    if status:
        stmt = stmt.where(rm.CalibrationQuestion.status == status)
    rows = (await session.execute(stmt.order_by(rm.CalibrationQuestion.number))).scalars()
    links = await _links(session, contour, rm.QuestionRisk, "question_id")
    flags = await _flag_kinds(session, contour, "question")
    out: list[dict[str, Any]] = [
        {
            "id": q.id,
            "number": q.number,
            "question": q.question,
            "purpose": q.purpose,
            "addressee": q.addressee,
            "status": q.status,
            "answer": q.answer,
            "answered_on": q.answered_on,
            "risk_codes": links.get(q.id, []),
            "flag_kinds": sorted(flags.get(str(q.number), [])),
        }
        for q in rows
    ]
    if risk_code:
        out = [q for q in out if norm_code(risk_code) in q["risk_codes"]]
    return out


async def patch_question(
    session: AsyncSession, contour: str, number: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    q = await session.scalar(
        select(rm.CalibrationQuestion).where(
            rm.CalibrationQuestion.contour == contour, rm.CalibrationQuestion.number == number
        )
    )
    if q is None:
        raise AppError(404, QUESTION_NOT_FOUND)
    values = _clean(data)
    if "status" in values and values["status"] is None:
        raise AppError(422, "Статус вопроса обязателен")
    jr = Journal(session, contour, user)
    key = str(q.number)
    changed = jr.apply(
        "risk_question", key, q, {k: v for k, v in values.items() if k in QUESTION_FIELDS}
    )
    if "risk_codes" in values:
        await _replace_links(session, contour, rm.QuestionRisk, "question_id", q.id,
                             values["risk_codes"] or [], f"вопрос {q.number}", jr,
                             "questions")  # fmt: skip
    texts = {QUESTION_FLAGS[f]: getattr(q, f) for f in changed if f in QUESTION_FLAGS}
    await refresh_flags(session, contour, "question", key, texts)
    await session.commit()
    return next(x for x in await list_questions(session, contour, None, None) if x["id"] == q.id)


# ---------- чек-лист ----------


async def list_checklist(
    session: AsyncSession, contour: str, filters: dict[str, Any]
) -> list[dict[str, Any]]:
    i = rm.ChecklistItem
    stmt = (
        select(i, rm.ChecklistArea.name, rm.ChecklistCategory.name)
        .outerjoin(rm.ChecklistArea, rm.ChecklistArea.id == i.area_id)
        .outerjoin(rm.ChecklistCategory, rm.ChecklistCategory.id == i.category_id)
        .where(i.contour == contour)
        .order_by(i.number)
    )
    if filters.get("grade"):
        stmt = stmt.where(i.grade_code.in_(filters["grade"]))
    if filters.get("area_id"):
        stmt = stmt.where(i.area_id.in_(filters["area_id"]))
    if filters.get("category_id"):
        stmt = stmt.where(i.category_id.in_(filters["category_id"]))
    links = await _links(session, contour, rm.ChecklistItemRisk, "item_id")
    out: list[dict[str, Any]] = [
        {
            "id": item.id,
            "number": item.number,
            "grade_code": item.grade_code,
            "norm_term": item.norm_term,
            "area_id": item.area_id,
            "area": area,
            "violation_group": item.violation_group,
            "violation": item.violation,
            "category_id": item.category_id,
            "category": category,
            "legal_basis": item.legal_basis,
            "update_note": item.update_note,
            "risk_codes": links.get(item.id, []),
        }
        for item, area, category in (await session.execute(stmt)).all()
    ]
    if filters.get("risk_code"):
        code = norm_code(filters["risk_code"])
        out = [x for x in out if code in x["risk_codes"]]
    if filters.get("q"):
        needle = filters["q"].strip().lower()
        fields = ("violation", "violation_group", "legal_basis", "update_note", "area", "category")
        out = [x for x in out if any(needle in (x[f] or "").lower() for f in fields)]
    return out


async def _item(session: AsyncSession, contour: str, number: int) -> rm.ChecklistItem:
    item = await session.scalar(
        select(rm.ChecklistItem).where(
            rm.ChecklistItem.contour == contour, rm.ChecklistItem.number == number
        )
    )
    if item is None:
        raise AppError(404, ITEM_NOT_FOUND)
    return item


async def _one_item(session: AsyncSession, contour: str, item_id: int) -> dict[str, Any]:
    return next(x for x in await list_checklist(session, contour, {}) if x["id"] == item_id)


async def patch_item(
    session: AsyncSession, contour: str, number: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    item = await _item(session, contour, number)
    values = _clean(data)
    if "violation" in values and values["violation"] is None:
        raise AppError(422, "Текст нарушения обязателен")
    for fld, model in (("area_id", rm.ChecklistArea), ("category_id", rm.ChecklistCategory)):
        if values.get(fld) is not None:
            found = await session.scalar(
                select(model.id).where(model.contour == contour, model.id == values[fld])
            )
            if found is None:
                raise AppError(422, "Значение справочника чек-листа не найдено")
    jr = Journal(session, contour, user)
    changed = jr.apply(
        "risk_checklist", str(item.number), item,
        {k: v for k, v in values.items() if k in ITEM_FIELDS},
    )  # fmt: skip
    texts = {ITEM_FLAGS[f]: getattr(item, f) for f in changed if f in ITEM_FLAGS}
    await refresh_flags(session, contour, "checklist_item", str(item.number), texts)
    await session.commit()
    return await _one_item(session, contour, item.id)


async def put_item_risks(
    session: AsyncSession, contour: str, number: int, codes: list[str], user: User
) -> dict[str, Any]:
    item = await _item(session, contour, number)
    jr = Journal(session, contour, user)
    await _replace_links(session, contour, rm.ChecklistItemRisk, "item_id", item.id, codes,
                         f"№ {item.number}", jr, "checklist_items")  # fmt: skip
    await session.commit()
    return await _one_item(session, contour, item.id)


# ---------- правила реагирования ----------


async def list_rules(
    session: AsyncSession, contour: str, filters: dict[str, Any]
) -> list[dict[str, Any]]:
    m = await active_methodology(session, contour)
    links = await _links(session, contour, rm.GradeRuleRisk, "rule_no")
    positions = await rule_positions(session, contour, m)  # «кто реагирует» (S19)
    out: list[dict[str, Any]] = [
        {
            "rule_no": r.sort,
            "version_id": m.version.id,
            "version_number": m.version.number,
            "source": r.source,
            "trigger": r.trigger,
            "grade_code": r.grade_code,
            "norm_term": r.norm_term,
            # ПДн: в «кто реагирует» бывают ФИО — маскируются
            "responders_text": mask_person_names(r.responders_text) or None,
            "action": r.action,
            "recorded_in": r.recorded_in,
            "risk_codes": links.get(r.sort, []),
            **positions[r.sort],
        }
        for r in m.rules
    ]
    if filters.get("grade"):
        out = [x for x in out if x["grade_code"] in filters["grade"]]
    if filters.get("source"):
        out = [x for x in out if x["source"] == filters["source"]]
    if filters.get("risk_code"):
        code = norm_code(filters["risk_code"])
        out = [x for x in out if code in x["risk_codes"]]
    if filters.get("q"):
        needle = filters["q"].strip().lower()
        fields = ("source", "trigger", "responders_text", "action", "recorded_in")
        out = [x for x in out if any(needle in (x[f] or "").lower() for f in fields)]
    return out


async def put_rule_risks(
    session: AsyncSession, contour: str, rule_no: int, codes: list[str], user: User
) -> dict[str, Any]:
    m = await active_methodology(session, contour)
    if rule_no not in {r.sort for r in m.rules}:
        raise AppError(404, RULE_NOT_FOUND)
    jr = Journal(session, contour, user)
    before = next(x for x in await list_rules(session, contour, {}) if x["rule_no"] == rule_no)
    await _replace_links(session, contour, rm.GradeRuleRisk, "rule_no", rule_no, codes,
                         f"правило {rule_no}", jr, "grade_rules")  # fmt: skip
    await session.flush()
    after = next(x for x in await list_rules(session, contour, {}) if x["rule_no"] == rule_no)
    if before["risk_codes"] != after["risk_codes"]:  # журнал правила: состав связей
        jr.add("risk_grade_rule", str(rule_no), "risks", before["risk_codes"], after["risk_codes"])
    await session.commit()
    return next(x for x in await list_rules(session, contour, {}) if x["rule_no"] == rule_no)
