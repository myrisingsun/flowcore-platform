"""Справочники модуля рисков контура (FR-M-08): источники, категории, статусы риска, типы
мероприятий, происхождение записи, области и категории чек-листа, группы нарушений.

Значения не удаляются физически: DELETE архивирует (is_active=false), но только если значение
нигде не используется — иначе 409 со списком использующих записей (коды рисков R-NN; для
типов мероприятий — коды M-NNNN, для чек-листа — номера пунктов). Изменения — в change_log
(entity risk_methodology, ключ «dictionary:вид:id»)."""

from typing import Any

from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db import risk_models as rm
from app.db.models import ChangeLog, User

ENTITY = "risk_methodology"
MODELS: dict[str, type[rm._Dictionary]] = {
    "sources": rm.Source,
    "categories": rm.Category,
    "risk_statuses": rm.RiskStatus,
    "action_types": rm.ActionType,
    "origins": rm.Origin,
    "checklist_areas": rm.ChecklistArea,
    "checklist_categories": rm.ChecklistCategory,
    "violation_groups": rm.ViolationGroup,
}
# вид -> колонка риска со ссылкой на значение
RISK_COLUMNS = {
    "sources": rm.Risk.source_id,
    "categories": rm.Risk.category_id,
    "risk_statuses": rm.Risk.status_id,
    "origins": rm.Risk.origin_id,
}
NOT_FOUND = "Значение справочника не найдено"
TAKEN = "Значение с таким наименованием уже есть в справочнике"


def _out(item: rm._Dictionary) -> dict[str, Any]:
    return {"id": item.id, "name": item.name, "sort": item.sort, "is_active": item.is_active}


def _log(session: AsyncSession, contour: str, user: User, kind: str, item_id: int,
         fld: str, old: Any, new: Any) -> None:  # fmt: skip
    session.add(
        ChangeLog(
            contour=contour,
            user_id=user.id,
            entity=ENTITY,
            entity_key=f"dictionary:{kind}:{item_id}",
            field=fld,
            old_value=None if old is None else str(old),
            new_value=None if new is None else str(new),
            comment="Справочник модуля рисков",
        )
    )


async def list_items(
    session: AsyncSession, contour: str, kind: str, include_archived: bool
) -> list[dict[str, Any]]:
    model = MODELS[kind]
    stmt = select(model).where(model.contour == contour)
    if not include_archived:
        stmt = stmt.where(model.is_active.is_(True))
    rows = await session.execute(stmt.order_by(model.sort, model.name))
    return [_out(i) for i in rows.scalars()]


async def _get(session: AsyncSession, contour: str, kind: str, item_id: int) -> rm._Dictionary:
    model = MODELS[kind]
    item = await session.scalar(select(model).where(model.contour == contour, model.id == item_id))
    if item is None:
        raise AppError(404, NOT_FOUND)
    return item


async def _name_taken(
    session: AsyncSession, contour: str, kind: str, name: str, item_id: int | None = None
) -> bool:
    model = MODELS[kind]
    stmt = select(model.id).where(model.contour == contour, func.lower(model.name) == name.lower())
    if item_id is not None:
        stmt = stmt.where(model.id != item_id)
    return await session.scalar(stmt) is not None


async def create_item(
    session: AsyncSession, contour: str, kind: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    model = MODELS[kind]
    name = data["name"].strip()
    if not name:
        raise AppError(422, "Наименование не может быть пустым")
    if await _name_taken(session, contour, kind, name):
        raise AppError(409, TAKEN, title="Конфликт")
    sort = data.get("sort")
    if sort is None:
        sort = (
            await session.scalar(
                select(func.coalesce(func.max(model.sort), 0)).where(model.contour == contour)
            )
            or 0
        ) + 1
    item = model(contour=contour, name=name, sort=sort, is_active=True)
    session.add(item)
    await session.flush()
    _log(session, contour, user, kind, item.id, "created", None, name)
    await session.commit()
    return _out(item)


async def update_item(
    session: AsyncSession,
    contour: str,
    kind: str,
    item_id: int,
    data: dict[str, Any],
    user: User,
) -> dict[str, Any]:
    item = await _get(session, contour, kind, item_id)
    if "name" in data and data["name"] is not None:
        data["name"] = data["name"].strip()
        if not data["name"]:
            raise AppError(422, "Наименование не может быть пустым")
        if await _name_taken(session, contour, kind, data["name"], item_id):
            raise AppError(409, TAKEN, title="Конфликт")
    new_name = data.get("name")
    if kind == "violation_groups" and new_name is not None and new_name != item.name:
        # пункты чек-листа хранят группу текстом: переименование переносится в них, иначе
        # проверка использования при удалении обходилась бы переименованием
        ci = rm.ChecklistItem
        await session.execute(
            update(ci)
            .where(ci.contour == contour, func.lower(ci.violation_group) == item.name.lower())
            .values(violation_group=new_name)
        )
    for fld in ("name", "sort", "is_active"):
        new = data.get(fld)
        if new is None or getattr(item, fld) == new:
            continue
        _log(session, contour, user, kind, item.id, fld, getattr(item, fld), new)
        setattr(item, fld, new)
    await session.commit()
    return _out(item)


async def usage(session: AsyncSession, contour: str, kind: str, item: rm._Dictionary) -> list[str]:
    """Кто использует значение: коды рисков / мероприятий / номера пунктов чек-листа."""
    if kind in RISK_COLUMNS:
        stmt: Any = select(rm.Risk.code).where(
            rm.Risk.contour == contour, RISK_COLUMNS[kind] == item.id
        )
        return sorted((await session.execute(stmt)).scalars())
    if kind == "action_types":
        stmt = select(rm.Action.code).where(
            rm.Action.contour == contour, rm.Action.action_type_id == item.id
        )
        return sorted((await session.execute(stmt)).scalars())
    ci = rm.ChecklistItem
    cond = {
        "checklist_areas": ci.area_id == item.id,
        "checklist_categories": ci.category_id == item.id,
        "violation_groups": func.lower(ci.violation_group) == item.name.lower(),
    }[kind]
    rows = await session.execute(
        select(ci.number).where(ci.contour == contour, cond).order_by(ci.number)
    )
    return [f"№ {n}" for n in rows.scalars()]


async def archive_item(
    session: AsyncSession, contour: str, kind: str, item_id: int, user: User
) -> dict[str, Any]:
    item = await _get(session, contour, kind, item_id)
    used = await usage(session, contour, kind, item)
    if used:
        raise AppError(
            409,
            f"Значение используется ({len(used)}): {', '.join(used[:20])}"
            + (" …" if len(used) > 20 else ""),
            title="Конфликт",
            extra={"used_by": used},
        )
    if item.is_active:
        _log(session, contour, user, kind, item.id, "is_active", True, False)
        item.is_active = False
        await session.commit()
    return _out(item)
