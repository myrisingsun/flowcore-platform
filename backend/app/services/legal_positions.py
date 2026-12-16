"""Юридические должности (спринт 29): список, ручное ведение, связь с управленческими.

Связь — ключ должности последней загрузки оргструктуры контура (management_key, без FK, как
роли процесса, ADR-15); у управленческой должности может быть несколько юридических.
Содержание ДИ: собственная правка (functions / requirements) приоритетнее того, что даёт
связанная управленческая (suggested — по справочной должности и функциональной матрице).
Правки идут под блокировкой контура, как и загрузка файла связки. В change_log содержание ДИ
не пишется — только имя поля. ФИО в ответах и логах нет: из оргструктуры берутся только
департамент, блок, название и ключи должностей."""

from collections.abc import Mapping, Sequence
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, LegalPosition, Position, User
from app.domain.reference import clean
from app.services.legal_import import contour_lock, key_columns
from app.services.orgchart import positions_tree
from app.services.process_roles import merged_positions
from app.services.reference import position_detail, with_sibling_card_processes

log = get_logger(__name__)

ENTITY = "legal_position"
NOT_IN_ORG = "Должность не найдена в текущей оргструктуре контура"
CONTENT_FIELDS = ("functions", "requirements")  # в change_log — без значений
_CENT = Decimal("0.01")


def _not_found() -> AppError:
    return AppError(404, "Юридическая должность не найдена")


def _conflict() -> AppError:
    return AppError(409, "Такая должность уже есть в этом подразделении юрлица", title="Конфликт")


def _has_text(value: str | None) -> bool:
    return bool(value and value.strip())


async def _management_index(session: AsyncSession, contour: str) -> dict[str, dict[str, Any]]:
    """Любой ключ слитой должности последней загрузки оргструктуры -> описание должности."""
    index: dict[str, dict[str, Any]] = {}
    for dep in (await positions_tree(session, contour))["departments"]:
        for blk in dep["blocks"]:
            for pos in blk["positions"]:
                item = {
                    "key": pos["key"],
                    "keys": list(pos["keys"]),
                    "name": pos["name"],
                    "department": dep["name"],
                    "block": blk["name"],
                    "in_orgchart": True,
                }
                index.update(dict.fromkeys(pos["keys"], item))
    return index


def _management(index: Mapping[str, dict[str, Any]], key: str | None) -> dict[str, Any] | None:
    """Управленческая должность связи; если её нет в текущей оргструктуре (загрузили новую) —
    описание из самого ключа «департамент|блок|должность»."""
    if key is None:
        return None
    if key in index:
        return index[key]
    department, block, name = key_columns(key)
    return {
        "key": key,
        "keys": [key],
        "name": name or key,
        "department": department,
        "block": block,
        "in_orgchart": False,
    }


def _out(lp: LegalPosition, index: Mapping[str, dict[str, Any]]) -> dict[str, Any]:
    return {
        "id": lp.id,
        "legal_entity": lp.legal_entity,
        "subdivision": lp.subdivision,
        "name": lp.name,
        "rate": lp.rate,
        "source": lp.source,
        "is_active": lp.is_active,
        "management_key": lp.management_key,
        "management": _management(index, lp.management_key),
        "has_functions": _has_text(lp.functions),
        "has_requirements": _has_text(lp.requirements),
    }


async def _suggested(
    session: AsyncSession, contour: str, management: Mapping[str, Any] | None
) -> dict[str, Any]:
    """Функции, требования и процессы с ролями связанной управленческой — из справочной
    должности (reference.position_detail). Справочная должность может быть заведена под любым
    из ключей слитой должности — берётся первая по порядку ключей; процессы, где роль
    карточки указана по другому ключу-брату, добавляются (в том числе без справочной
    должности). Нет связи — пусто."""
    fm: Mapping[str, Any] = {}
    note: str | None = None
    processes: list[dict[str, Any]] = []
    if management is None:
        return {"functions": "", "requirements": "", "processes": processes}
    keys: list[str] = management["keys"]
    known = set(
        (
            await session.execute(
                select(Position.key).where(Position.contour == contour, Position.key.in_(keys))
            )
        ).scalars()
    )
    key = next((k for k in keys if k in known), None)
    if key is not None:
        ref = await position_detail(session, contour, key)
        fm, note, processes = ref["fm"] or {}, ref["requirements_note"], ref["processes"]
    processes = await with_sibling_card_processes(
        session, contour, processes, [k for k in keys if k != key]
    )
    parts = ((fm.get("requirements") or "").strip(), (note or "").strip())
    return {
        "functions": (fm.get("functions") or "").strip(),
        "requirements": "\n".join(p for p in parts if p),
        "processes": [
            {"number": p["number"], "name": p["name"], "roles": p["roles"]} for p in processes
        ],
    }


async def _get(session: AsyncSession, contour: str, lp_id: int) -> LegalPosition:
    lp = (
        await session.execute(
            select(LegalPosition).where(LegalPosition.contour == contour, LegalPosition.id == lp_id)
        )
    ).scalar_one_or_none()
    if lp is None:
        raise _not_found()
    return lp


async def _identity_taken(
    session: AsyncSession,
    contour: str,
    legal_entity: str,
    subdivision: str,
    name: str,
    exclude_id: int | None = None,
) -> bool:
    stmt = select(LegalPosition.id).where(
        LegalPosition.contour == contour,
        LegalPosition.legal_entity == legal_entity,
        LegalPosition.subdivision == subdivision,
        LegalPosition.name == name,
    )
    if exclude_id is not None:
        stmt = stmt.where(LegalPosition.id != exclude_id)
    return (await session.execute(stmt.limit(1))).first() is not None


def _log(contour: str, user: User, lp_id: int, field: str, old: object, new: object) -> ChangeLog:
    """Значения — только для названия, ставки и ключа; содержание ДИ — без значений."""
    keep = field not in CONTENT_FIELDS
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=ENTITY,
        entity_key=str(lp_id),
        field=field,
        old_value=None if old is None or not keep else str(old),
        new_value=None if new is None or not keep else str(new),
    )


async def list_positions(
    session: AsyncSession,
    contour: str,
    legal_entity: str | None = None,
    subdivision: str | None = None,
    active: bool | None = None,
    management_keys: list[str] | None = None,
) -> list[dict[str, Any]]:
    """Юридические должности контура по юрлицу, подразделению и названию. Фильтр — точное
    совпадение, если параметр передан (пустое подразделение — должности без подразделения);
    management_keys — связь с одной из этих управленческих должностей."""
    stmt = select(LegalPosition).where(LegalPosition.contour == contour)
    if legal_entity is not None:
        stmt = stmt.where(LegalPosition.legal_entity == legal_entity)
    if subdivision is not None:
        stmt = stmt.where(LegalPosition.subdivision == subdivision)
    if active is not None:
        stmt = stmt.where(LegalPosition.is_active.is_(active))
    if management_keys is not None:
        stmt = stmt.where(LegalPosition.management_key.in_(management_keys))
    rows = sorted(
        (await session.execute(stmt)).scalars(),
        key=lambda p: (p.legal_entity, p.subdivision, p.name, p.id),
    )
    index = await _management_index(session, contour)
    return [_out(p, index) for p in rows]


async def detail(session: AsyncSession, contour: str, lp_id: int) -> dict[str, Any]:
    """Карточка: поля списка, собственная правка содержания ДИ и то, что даёт связанная
    управленческая (suggested). Чужой контур или нет id — 404."""
    lp = await _get(session, contour, lp_id)
    index = await _management_index(session, contour)
    out = _out(lp, index)
    return {
        **out,
        "functions": lp.functions,
        "requirements": lp.requirements,
        "suggested": await _suggested(session, contour, out["management"]),
    }


async def contexts_data(
    session: AsyncSession, contour: str, positions: Sequence[LegalPosition]
) -> dict[int, dict[str, Any]]:
    """Для пакетной сборки ДИ: id юридической должности -> {management, suggested} — как в
    карточке (detail), но без запросов на каждую должность: оргструктура читается один раз,
    suggested считается один раз на управленческую должность и общий для её юридических."""
    index = await _management_index(session, contour)
    by_management: dict[str, dict[str, Any]] = {}
    out: dict[int, dict[str, Any]] = {}
    for lp in positions:
        management = _management(index, lp.management_key)
        if management is None:
            suggested = await _suggested(session, contour, None)  # без запросов
        else:
            if management["key"] not in by_management:
                by_management[management["key"]] = await _suggested(session, contour, management)
            suggested = by_management[management["key"]]
        out[lp.id] = {"management": management, "suggested": suggested}
    return out


async def unlinked(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Должности последней загрузки оргструктуры (слитые по названию), ни один ключ которых не
    указан в management_key активных юридических должностей контура."""
    linked = set(
        (
            await session.execute(
                select(LegalPosition.management_key).where(
                    LegalPosition.contour == contour,
                    LegalPosition.is_active.is_(True),
                    LegalPosition.management_key.is_not(None),
                )
            )
        ).scalars()
    )
    out = [
        {
            "key": pos["key"],
            "keys": list(pos["keys"]),
            "name": pos["name"],
            "department": dep["name"],
            "block": blk["name"],
        }
        for dep in (await positions_tree(session, contour))["departments"]
        for blk in dep["blocks"]
        for pos in blk["positions"]
        if linked.isdisjoint(pos["keys"])
    ]
    return sorted(out, key=lambda p: (p["department"], p["block"], p["name"]))


async def create(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Ручная юридическая должность (source='manual'): без связи и без правки содержания."""
    await contour_lock(session, contour)
    legal_entity, subdivision, name = (
        clean(data.get(f)) for f in ("legal_entity", "subdivision", "name")
    )
    if not legal_entity or not name:
        raise AppError(422, "Укажите юридическое лицо и название должности")
    if await _identity_taken(session, contour, legal_entity, subdivision, name):
        raise _conflict()
    rate = data.get("rate")
    lp = LegalPosition(
        contour=contour,
        legal_entity=legal_entity,
        subdivision=subdivision,
        name=name,
        rate=rate.quantize(_CENT) if rate is not None else None,
        source="manual",
        is_active=True,
    )
    session.add(lp)
    await session.flush()
    session.add(_log(contour, user, lp.id, "created", None, name))
    await session.commit()
    log.info("legal_position_created", extra={"contour": contour, "legal_position_id": lp.id})
    return await detail(session, contour, lp.id)


async def update(
    session: AsyncSession, contour: str, lp_id: int, fields: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """fields — только переданные поля (PATCH): name, rate, management_key, functions,
    requirements; null снимает связь, ставки и правку содержания. Ключ связи проверяется по
    последней загрузке оргструктуры контура, если он меняется (допустим любой ключ слитой
    должности). Название меняется только у ручных должностей: строка из файла связки
    определяется (юрлицо, подразделение, название), переименование потеряло бы её правки ДИ при
    следующей загрузке; то же самое название — не изменение."""
    await contour_lock(session, contour)
    lp = await _get(session, contour, lp_id)
    changes: dict[str, Any] = {}
    if "name" in fields:
        changes["name"] = clean(fields["name"])
        if not changes["name"]:
            raise AppError(422, "Название должности не может быть пустым")
        if changes["name"] != lp.name:
            if lp.source == "file":  # иначе загрузка файла заведёт строку со старым названием
                raise AppError(
                    409, "Название должности из файла связки меняется в файле", title="Конфликт"
                )
            if await _identity_taken(
                session, contour, lp.legal_entity, lp.subdivision, changes["name"], lp.id
            ):
                raise _conflict()
    if "rate" in fields:
        rate = fields["rate"]
        changes["rate"] = rate.quantize(_CENT) if rate is not None else None
    if "management_key" in fields:
        key = fields["management_key"]
        if key is not None and key != lp.management_key:
            if key not in await merged_positions(session, contour, {key}):
                raise AppError(422, NOT_IN_ORG)
        changes["management_key"] = key
    for field in CONTENT_FIELDS:
        if field in fields:
            text = fields[field]
            changes[field] = (text.strip() or None) if text is not None else None

    changed = []
    for field, new in changes.items():
        old = getattr(lp, field)
        if old == new:
            continue
        setattr(lp, field, new)
        session.add(_log(contour, user, lp.id, field, old, new))
        changed.append(field)
    await session.commit()
    if changed:
        log.info(
            "legal_position_updated",
            extra={"contour": contour, "legal_position_id": lp.id, "fields": changed},
        )
    return await detail(session, contour, lp.id)


async def delete(session: AsyncSession, contour: str, lp_id: int, user: User) -> None:
    """Удаляются только заведённые вручную; строки из файла связки деактивирует загрузка."""
    await contour_lock(session, contour)
    lp = await _get(session, contour, lp_id)
    if lp.source != "manual":
        raise AppError(
            409, "Должность из файла связки удалить нельзя: уберите её из файла", title="Конфликт"
        )
    session.add(_log(contour, user, lp.id, "deleted", lp.name, None))
    await session.delete(lp)
    await session.commit()
    log.info("legal_position_deleted", extra={"contour": contour, "legal_position_id": lp_id})
