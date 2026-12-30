import uuid
from collections.abc import Collection, Mapping
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.db.models import (
    BusinessUnit,
    ChangeLog,
    Driver,
    FmImport,
    FmRow,
    FmRowProcess,
    Position,
    Process,
    ProcessRole,
    Setting,
    Subdivision,
    User,
)
from app.domain.reference import (
    NormStatus,
    is_valid_driver_code,
    norm_status,
    validate_base_min,
    validate_norm,
)
from app.services import control_points
from app.services.org_import import facts_of_import, latest_import_id
from app.services.process_import import number_key
from app.services.process_roles import merged_positions

POSITION_FIELDS = (
    "calc_type",
    "driver_code",
    "norm_input",
    "norm_source",
    "base_min",
    "load_phase",
    "rationale",
    "requirements_note",
    "is_active",
)
# при calc_type = fixed драйвер и норматив игнорируются
_IGNORED_WHEN_FIXED = {"driver_code", "norm_input"}


def fmt(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, Decimal):
        return format(value.normalize(), "f")
    return str(value)


def _log_changes(
    session: AsyncSession,
    user_id: uuid.UUID,
    entity: str,
    entity_key: str,
    obj: Any,
    changes: Mapping[str, Any],
) -> int:
    """Применяет изменения к obj и добавляет по записи change_log на изменённое поле
    (в контуре obj)."""
    n = 0
    for name, new in changes.items():
        old = getattr(obj, name)
        if old == new:
            continue
        setattr(obj, name, new)
        session.add(
            ChangeLog(
                contour=obj.contour,
                user_id=user_id,
                entity=entity,
                entity_key=entity_key,
                field=name,
                old_value=fmt(old),
                new_value=fmt(new),
            )
        )
        n += 1
    return n


def _unprocessable(detail: str) -> AppError:
    return AppError(422, detail)


async def _check_driver(session: AsyncSession, contour: str, code: str | None) -> None:
    if code is None:
        return
    if not is_valid_driver_code(code) or await session.get(Driver, (contour, code)) is None:
        raise _unprocessable("Драйвер должен быть одним из D01–D25")


def _validate_position_changes(changes: dict[str, Any]) -> None:
    if (v := changes.get("norm_input")) is not None and (msg := validate_norm(v)):
        raise _unprocessable(msg)
    if "base_min" in changes:
        if changes["base_min"] is None:
            raise _unprocessable("Базовая численность обязательна")
        if msg := validate_base_min(changes["base_min"]):
            raise _unprocessable(msg)
    if "is_active" in changes and changes["is_active"] is None:
        raise _unprocessable("Признак активности обязателен")
    if "calc_type" in changes and changes["calc_type"] not in ("fixed", "driver"):
        raise _unprocessable("Тип расчёта: fixed или driver")


async def _apply_position_patch(
    session: AsyncSession, user_id: uuid.UUID, pos: Position, fields: Mapping[str, Any]
) -> int:
    changes = {k: v for k, v in fields.items() if k in POSITION_FIELDS}
    if "requirements_note" in changes:  # пустое уточнение = нет уточнения
        changes["requirements_note"] = (changes["requirements_note"] or "").strip() or None
    _validate_position_changes(changes)
    if changes.get("calc_type", pos.calc_type) == "fixed":
        changes = {k: v for k, v in changes.items() if k not in _IGNORED_WHEN_FIXED}
    await _check_driver(session, pos.contour, changes.get("driver_code"))
    return _log_changes(session, user_id, "position", pos.key, pos, changes)


async def _get_position(session: AsyncSession, contour: str, key: str) -> Position:
    pos = (
        await session.execute(
            select(Position).where(Position.contour == contour, Position.key == key)
        )
    ).scalar_one_or_none()
    if pos is None:
        raise AppError(404, "Должность не найдена")
    return pos


async def patch_position(
    session: AsyncSession, user: User, contour: str, key: str, fields: Mapping[str, Any]
) -> None:
    pos = await _get_position(session, contour, key)
    await _apply_position_patch(session, user.id, pos, fields)
    await session.commit()


async def bulk_patch_positions(
    session: AsyncSession, user: User, contour: str, keys: list[str], fields: Mapping[str, Any]
) -> dict[str, int]:
    unique = list(dict.fromkeys(keys))
    stmt = select(Position).where(Position.contour == contour, Position.key.in_(unique))
    found = {p.key: p for p in (await session.execute(stmt)).scalars()}
    absent = [k for k in unique if k not in found]
    if absent:
        raise AppError(404, f"Должности не найдены: {len(absent)}")
    entries = 0
    for k in unique:
        entries += await _apply_position_patch(session, user.id, found[k], fields)
    await session.commit()
    return {"updated": len(unique), "log_entries": entries}


async def _context(
    session: AsyncSession, contour: str
) -> tuple[dict[str, int], dict[str, Decimal | None]]:
    facts = await facts_of_import(session, await latest_import_id(session, contour))
    rows = await session.execute(
        select(Driver.code, Driver.base_value).where(Driver.contour == contour)
    )
    bases = {c: v for c, v in rows.all()}
    return facts, bases


def _status(p: Position, facts: dict[str, int], bases: dict[str, Decimal | None]) -> NormStatus:
    base = bases.get(p.driver_code) if p.driver_code else None
    return norm_status(p.calc_type, p.norm_input, base, facts.get(p.key, 0))


def _item(p: Position, facts: dict[str, int], bases: dict[str, Decimal | None]) -> dict[str, Any]:
    return {
        "key": p.key,
        "name": p.name,
        "department": p.department,
        "block": p.block,
        "calc_type": p.calc_type,
        "driver_code": p.driver_code,
        "fact": facts.get(p.key, 0),
        "norm_status": _status(p, facts, bases),
        "is_active": p.is_active,
    }


async def structure_tree(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    facts, bases = await _context(session, contour)
    bus = (
        await session.execute(
            select(BusinessUnit)
            .where(BusinessUnit.contour == contour)
            .order_by(BusinessUnit.sort, BusinessUnit.id)
        )
    ).scalars()
    subs = (
        await session.execute(
            select(Subdivision)
            .where(Subdivision.contour == contour)
            .order_by(Subdivision.sort, Subdivision.id)
        )
    ).scalars()
    poss = (
        await session.execute(
            select(Position).where(Position.contour == contour).order_by(Position.id)
        )
    ).scalars()
    by_sub: dict[int, list[dict[str, Any]]] = {}
    for p in poss:
        by_sub.setdefault(p.subdivision_id, []).append(_item(p, facts, bases))
    by_bu: dict[int, list[dict[str, Any]]] = {}
    for s in subs:
        items = by_sub.get(s.id, [])
        by_bu.setdefault(s.business_unit_id, []).append(
            {
                "id": s.id,
                "name": s.name,
                "fact_total": sum(i["fact"] for i in items),
                "positions": items,
            }
        )
    return [
        {
            "business_unit": {"id": b.id, "name": b.name},
            "fact_total": sum(s["fact_total"] for s in by_bu.get(b.id, [])),
            "subdivisions": by_bu.get(b.id, []),
        }
        for b in bus
    ]


async def list_positions(
    session: AsyncSession, contour: str, needs_driver: bool
) -> list[dict[str, Any]]:
    facts, bases = await _context(session, contour)
    stmt = select(Position).where(Position.contour == contour).order_by(Position.id)
    if needs_driver:
        stmt = stmt.where(
            or_(
                Position.is_active.is_(False),
                (Position.calc_type == "driver") & Position.driver_code.is_(None),
            )
        )
    return [
        {**_item(p, facts, bases), "subdivision_id": p.subdivision_id}
        for p in (await session.execute(stmt)).scalars()
    ]


async def position_detail(session: AsyncSession, contour: str, key: str) -> dict[str, Any]:
    p = await _get_position(session, contour, key)
    facts, bases = await _context(session, contour)
    sub = await session.get(Subdivision, p.subdivision_id)
    bu = await session.get(BusinessUnit, sub.business_unit_id) if sub else None
    driver = await session.get(Driver, (contour, p.driver_code)) if p.driver_code else None
    fm = None
    processes: list[dict[str, Any]] = []
    if p.fm_row_n is not None:
        fm_row = (
            await session.execute(
                select(FmRow)
                .join(FmImport, FmImport.id == FmRow.import_id)
                .where(FmImport.contour == contour, FmRow.n == p.fm_row_n)
                .order_by(FmImport.id.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        if fm_row:
            fm = {
                "n": fm_row.n,
                "functions": fm_row.functions,
                "processes": fm_row.processes,
                "driver_text": fm_row.driver_text,
                "requirements": fm_row.requirements,
            }
            processes = await _fm_row_processes(session, contour, fm_row.id)
    # роль могла быть указана по любому ключу слитой должности
    merged = (await merged_positions(session, contour, {p.key})).get(p.key)
    keys = merged.keys if merged else [p.key]
    processes = _merge_roles(
        processes,
        await _card_processes(session, contour, keys),
        await _set_processes(session, contour, keys),
    )
    return {
        "key": p.key,
        "name": p.name,
        "department": p.department,
        "block": p.block,
        "subdivision_id": p.subdivision_id,
        "subdivision_name": sub.name if sub else None,
        "business_unit": bu.name if bu else None,
        "calc_type": p.calc_type,
        "driver_code": p.driver_code,
        "driver_name": driver.name if driver else None,
        "norm_input": p.norm_input,
        "norm_source": p.norm_source,
        "base_min": p.base_min,
        "load_phase": p.load_phase,
        "rationale": p.rationale,
        "is_active": p.is_active,
        "fact": facts.get(p.key, 0),
        "norm_status": _status(p, facts, bases),
        "fm": fm,
        "requirements_note": p.requirements_note,
        "processes": processes,
        # контрольные точки (ADR-28): должность — ответственная или владелец процесса
        "control_points": await control_points.position_points(session, contour, *keys),
    }


def _role_key(role: str) -> int:
    return 0 if role == "owner" else 1


# роли должности в процессе: карточка процесса (ADR-15, ADR-46 — по старшинству), затем
# функциональная матрица
POSITION_ROLES = (
    "process_owner",
    "process_executor",
    "process_participant",
    "process_informed",
    "process_manager",
    "process_methodologist",
    "owner",
    "participant",
)
_MATRIX_ROLES = ("owner", "participant")
_SET_ROLES = ("process_executor", "process_participant", "process_informed")
_CARD_ROLES = {
    "owner": "process_owner",
    "manager": "process_manager",
    "methodologist": "process_methodologist",
}


async def _card_processes(
    session: AsyncSession, contour: str, keys: Collection[str]
) -> list[dict[str, Any]]:
    """Процессы перечня контура, где должность (keys — ключи слитой) — владелец, менеджер или
    методолог (по *_key)."""
    rows = await session.execute(
        select(Process).where(
            Process.contour == contour,
            or_(
                Process.owner_key.in_(keys),
                Process.manager_key.in_(keys),
                Process.methodologist_key.in_(keys),
            ),
        )
    )
    return [
        {"number": p.number, "name": p.name, "map_code": p.map_code, "role": role}
        for p in rows.scalars()
        for fld, role in _CARD_ROLES.items()
        if getattr(p, f"{fld}_key") in keys
    ]


async def _set_processes(
    session: AsyncSession, contour: str, keys: Collection[str]
) -> list[dict[str, Any]]:
    """Процессы перечня контура, где должность исполняет, участвует или информируется
    (process_role, ADR-46). Только окно должности: в содержание юридических должностей
    и инструкций эти роли не входят."""
    sets = await session.execute(
        select(Process.number, Process.name, Process.map_code, ProcessRole.role)
        .join(
            ProcessRole,
            (ProcessRole.contour == Process.contour)
            & (ProcessRole.process_number == Process.number),
        )
        .where(Process.contour == contour, ProcessRole.position_key.in_(keys))
    )
    return [
        {"number": number, "name": name, "map_code": map_code, "role": f"process_{role}"}
        for number, name, map_code, role in sets.all()
    ]


def _merge_roles(*groups: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Одна строка на процесс со списком ролей (порядок POSITION_ROLES); role — роль по
    матрице, если есть, иначе первая (совместимость). Сортировка — по первой роли и номеру."""
    rank = {r: i for i, r in enumerate(POSITION_ROLES)}
    out: dict[str, dict[str, Any]] = {}
    for item in (i for g in groups for i in g):
        row = out.setdefault(
            item["number"],
            {
                "number": item["number"],
                "name": item["name"],
                "map_code": item["map_code"],
                "roles": [],
            },
        )
        if item["role"] not in row["roles"]:
            row["roles"].append(item["role"])
    for row in out.values():
        row["roles"].sort(key=rank.__getitem__)
        row["role"] = next((r for r in row["roles"] if r in _MATRIX_ROLES), row["roles"][0])
    return sorted(out.values(), key=lambda x: (rank[x["roles"][0]], number_key(x["number"])))


async def with_sibling_card_processes(
    session: AsyncSession, contour: str, processes: list[dict[str, Any]], keys: list[str]
) -> list[dict[str, Any]]:
    """processes — из position_detail одной должности; дополняются процессами, где роль
    карточки (владелец / менеджер / методолог) указана по любому из keys — ключам-братьям
    слитой должности. Роли набора (ADR-46) в содержание должности не входят. Роли одного
    процесса объединяются, порядок и сортировка — как в position_detail."""
    own = [{**p, "role": r} for p in processes for r in p["roles"] if r not in _SET_ROLES]
    return _merge_roles(own, await _card_processes(session, contour, keys))


async def _fm_row_processes(
    session: AsyncSession, contour: str, fm_row_id: int
) -> list[dict[str, Any]]:
    """Процессы строки ФМ: владеет — сначала, затем по номеру; name/map_code — из перечня
    того же контура."""
    rows = await session.execute(
        select(FmRowProcess.process_number, FmRowProcess.role, Process.name, Process.map_code)
        .join(
            Process,
            (Process.contour == contour) & (Process.number == FmRowProcess.process_number),
            isouter=True,
        )
        .where(FmRowProcess.fm_row_id == fm_row_id)
    )
    out = [
        {"number": number, "name": name, "map_code": map_code, "role": role}
        for number, role, name, map_code in rows.all()
    ]
    return sorted(out, key=lambda x: (_role_key(x["role"]), number_key(x["number"])))


async def process_positions(
    session: AsyncSession, contour: str, number: str
) -> list[dict[str, Any]]:
    """Должности, чья строка ФМ (последняя загрузка контура по номеру строки) ссылается
    на процесс."""
    latest = (
        select(FmRow.id, FmRow.n)
        .join(FmImport, FmImport.id == FmRow.import_id)
        .where(FmImport.contour == contour)
        .ext(distinct_on(FmRow.n))
        .order_by(FmRow.n, FmRow.import_id.desc())
        .subquery()
    )
    rows = await session.execute(
        select(Position, FmRowProcess.role)
        .join(latest, latest.c.n == Position.fm_row_n)
        .join(FmRowProcess, FmRowProcess.fm_row_id == latest.c.id)
        .where(Position.contour == contour, FmRowProcess.process_number == number)
        .order_by(Position.id)
    )
    out = [
        {"key": p.key, "name": p.name, "department": p.department, "block": p.block, "role": role}
        for p, role in rows.all()
    ]
    return sorted(out, key=lambda x: _role_key(x["role"]))


# ---- драйверы и параметры ----


async def _driver_out(session: AsyncSession, d: Driver, counts: dict[str, int]) -> dict[str, Any]:
    return {
        "code": d.code,
        "name": d.name,
        "unit": d.unit,
        "logic": d.logic,
        "base_value": d.base_value,
        "base_value_source": d.base_value_source,
        "positions_count": counts.get(d.code, 0),
    }


async def _driver_counts(session: AsyncSession, contour: str) -> dict[str, int]:
    rows = await session.execute(
        select(Position.driver_code, func.count())
        .where(
            Position.contour == contour,
            Position.is_active.is_(True),  # только участвующие в расчёте
            Position.calc_type == "driver",
            Position.driver_code.is_not(None),
        )
        .group_by(Position.driver_code)
    )
    return {c: n for c, n in rows.all() if c}


async def list_drivers(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    counts = await _driver_counts(session, contour)
    ds = (
        await session.execute(select(Driver).where(Driver.contour == contour).order_by(Driver.code))
    ).scalars()
    return [await _driver_out(session, d, counts) for d in ds]


async def _get_driver(session: AsyncSession, contour: str, code: str) -> Driver:
    d = await session.get(Driver, (contour, code))
    if d is None:
        raise AppError(404, "Драйвер не найден")
    return d


async def get_driver(session: AsyncSession, contour: str, code: str) -> dict[str, Any]:
    return await _driver_out(
        session, await _get_driver(session, contour, code), await _driver_counts(session, contour)
    )


async def patch_driver(
    session: AsyncSession, user: User, contour: str, code: str, fields: Mapping[str, Any]
) -> None:
    d = await _get_driver(session, contour, code)
    changes = {k: v for k, v in fields.items() if k in ("base_value", "base_value_source")}
    if (v := changes.get("base_value")) is not None and (not v.is_finite() or v < 0):
        raise _unprocessable("Базовое значение не может быть отрицательным")
    _log_changes(session, user.id, "driver", code, d, changes)
    await session.commit()


def setting_out(s: Setting) -> dict[str, Any]:
    return {"code": s.code, "name": s.name, "value": s.value, "unit": s.unit, "comment": s.comment}


async def list_settings(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    rows = await session.execute(
        select(Setting).where(Setting.contour == contour).order_by(Setting.code)
    )
    return [setting_out(s) for s in rows.scalars()]


async def get_setting(session: AsyncSession, contour: str, code: str) -> Setting:
    s = await session.get(Setting, (contour, code))
    if s is None:
        raise AppError(404, "Параметр не найден")
    return s


async def patch_setting(
    session: AsyncSession, user: User, contour: str, code: str, fields: Mapping[str, Any]
) -> None:
    s = await get_setting(session, contour, code)
    changes = {k: v for k, v in fields.items() if k in ("value", "comment")}
    if "value" in changes and changes["value"] is None:
        raise _unprocessable("Значение параметра обязательно")
    _log_changes(session, user.id, "setting", code, s, changes)
    await session.commit()


# ---- журнал ----


async def audit(
    session: AsyncSession,
    contour: str,
    entity: str | None,
    date_from: date | None,
    date_to: date | None,
    limit: int,
    offset: int,
) -> dict[str, Any]:
    """Страница журнала контура: все сущности для любой роли контура (ADR-22)."""
    # учётные записи (entity user, ADR-22) и настройки сервиса (entity service, S47) — не данные
    # контура: в журнал контура не выводятся
    conds = [ChangeLog.contour == contour, ChangeLog.entity.not_in(("user", "service"))]
    if entity:
        conds.append(ChangeLog.entity == entity)
    if date_from:
        conds.append(ChangeLog.ts >= datetime.combine(date_from, datetime.min.time(), UTC))
    if date_to:
        end = datetime.combine(date_to + timedelta(days=1), datetime.min.time(), UTC)
        conds.append(ChangeLog.ts < end)
    total = (
        await session.execute(select(func.count()).select_from(ChangeLog).where(*conds))
    ).scalar_one()
    rows = await session.execute(
        select(ChangeLog, User.login)
        .join(User, User.id == ChangeLog.user_id, isouter=True)
        .where(*conds)
        .order_by(ChangeLog.ts.desc(), ChangeLog.id.desc())
        .limit(limit)
        .offset(offset)
    )
    items = [
        {
            "ts": c.ts,
            "user_login": login,
            "entity": c.entity,
            "entity_key": c.entity_key,
            "field": c.field,
            "old_value": c.old_value,
            "new_value": c.new_value,
            "comment": c.comment,
        }
        for c, login in rows.all()
    ]
    return {"items": items, "total": total}
