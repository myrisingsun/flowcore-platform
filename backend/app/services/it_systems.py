"""Справочник ИТ-систем контура (спринт 12): ведение, «касание функционала», импорт из xlsx.

Номера процессов в касании функционала проверяются по текущему перечню контура и хранятся
без FK (как оценки зрелости): после повторного импорта перечня связь с исчезнувшим номером
остаётся, process_name — null. Имя системы уникально в контуре без учёта регистра.
Владелец системы может содержать ФИО: в логи пишутся только id и счётчики.
"""

import asyncio
import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, ItSystem, ItSystemFunction, Process, ProcessItSystem, User
from app.domain.reference import clean
from app.services import it_maturity
from app.services.process_import import normalize_number, number_key
from app.services.xlsx import XlsxError, check_upload, find_sheet_rows

log = get_logger(__name__)

ENTITY = "it_system"
SHEET = "ИТ-системы"
FIELDS = ("name", "vendor", "kind", "description", "owner")
EDITABLE = (*FIELDS, "is_active")
IMPORT_COMMENT = "Импорт из файла"
# заголовки шаблона импорта; сопоставление колонок — по началу нормализованного заголовка
TEMPLATE_HEADERS = ["Наименование", "Производитель/Вендор", "Тип", "Описание", "Владелец",
                    "Процессы"]  # fmt: skip
_COLUMNS: dict[str, tuple[str, ...]] = {
    "name": ("наименование",),
    "vendor": ("производитель", "вендор"),
    "kind": ("тип",),
    "description": ("описание",),
    "owner": ("владелец",),
    "processes": ("процессы",),
}
NAME_MAX, VENDOR_MAX, KIND_MAX = 300, 300, 200  # символов; вендор и тип обрезаются
_SPLIT = re.compile(r"[;,\n]+")


def _conflict() -> AppError:
    return AppError(409, "ИТ-система с таким наименованием уже есть", title="Конфликт")


def _fmt_numbers(numbers: Iterable[str]) -> str | None:
    return "; ".join(sorted(numbers, key=number_key)) or None


async def process_names(session: AsyncSession, contour: str) -> dict[str, str]:
    rows = await session.execute(
        select(Process.number, Process.name).where(Process.contour == contour)
    )
    return {n: name for n, name in rows.all()}


async def _name_taken(
    session: AsyncSession, contour: str, name: str, exclude_id: int | None = None
) -> bool:
    stmt = select(ItSystem.id).where(
        ItSystem.contour == contour, func.lower(ItSystem.name) == name.lower()
    )
    if exclude_id is not None:
        stmt = stmt.where(ItSystem.id != exclude_id)
    return (await session.execute(stmt.limit(1))).first() is not None


async def systems_out(
    session: AsyncSession, contour: str, systems: list[ItSystem]
) -> list[dict[str, Any]]:
    """Системы с касанием функционала (functions) и процессами, где система выбрана (used_in).
    processes_count — число процессов в касании функционала; processes — объединение обоих
    источников по номеру (с уровнем ИТ из перечня и текущей оценкой ИТ контура — спринт 51),
    processes_total — их число."""
    ids = [s.id for s in systems]
    funcs: dict[int, list[ItSystemFunction]] = {i: [] for i in ids}
    used: dict[int, list[str]] = {i: [] for i in ids}
    if ids:
        for f in (
            await session.execute(
                select(ItSystemFunction).where(ItSystemFunction.it_system_id.in_(ids))
            )
        ).scalars():
            funcs[f.it_system_id].append(f)
        rows = await session.execute(
            select(ProcessItSystem.it_system_id, ProcessItSystem.process_number).where(
                ProcessItSystem.contour == contour, ProcessItSystem.it_system_id.in_(ids)
            )
        )
        for sid, number in rows.all():
            used[sid].append(number)
    procs = {
        n: (name, it_level)
        for n, name, it_level in (
            await session.execute(
                select(Process.number, Process.name, Process.it_level).where(
                    Process.contour == contour
                )
            )
        ).all()
    }
    # оценка ИТ — тот же источник, что it_automation процесса (ItState)
    levels = (await it_maturity.state(session, contour)).levels if ids else {}
    out = []
    for s in systems:
        fs = sorted(funcs[s.id], key=lambda f: number_key(f.process_number))
        used_in = sorted(used[s.id], key=number_key)
        processes = _system_processes(fs, used_in, procs, levels)
        out.append(
            {
                **{c: getattr(s, c) for c in ("id", *EDITABLE, "created_at", "updated_at")},
                "processes_count": len(fs),
                "functions": [
                    {
                        "process_number": f.process_number,
                        "process_name": procs.get(f.process_number, (None, None))[0],
                        "note": f.note,
                    }
                    for f in fs
                ],
                "used_in": used_in,
                "processes": processes,
                "processes_total": len(processes),
            }
        )
    return out


def _system_processes(
    funcs: list[ItSystemFunction],
    used_in: list[str],
    procs: dict[str, tuple[str, str | None]],
    levels: dict[str, int],
) -> list[dict[str, Any]]:
    """Процессы системы по номеру: источники «касание функционала» / «ИТ-оценка процесса»;
    it_automation — текущая оценка ИТ процесса в контуре (null — не оценён)."""
    rows: dict[str, dict[str, Any]] = {}
    for number, source, note in [
        *((f.process_number, "functions", f.note) for f in funcs),
        *((n, "assessment", None) for n in used_in),
    ]:
        name, it_level = procs.get(number, (None, None))
        row = rows.setdefault(
            number,
            {
                "number": number,
                "name": name,
                "it_level": it_level,
                "it_automation": levels.get(number),
                "sources": [],
                "note": None,
            },
        )
        row["sources"].append(source)
        row["note"] = row["note"] or note
    return sorted(rows.values(), key=lambda r: number_key(r["number"]))


async def list_systems(
    session: AsyncSession, contour: str, q: str | None = None, active: bool | None = None
) -> list[dict[str, Any]]:
    stmt = select(ItSystem).where(ItSystem.contour == contour).order_by(func.lower(ItSystem.name))
    if active is not None:
        stmt = stmt.where(ItSystem.is_active.is_(active))
    if q and q.strip():
        text = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        like = f"%{text}%"
        stmt = stmt.where(
            or_(ItSystem.name.ilike(like), ItSystem.vendor.ilike(like), ItSystem.kind.ilike(like))
        )
    return await systems_out(session, contour, list((await session.execute(stmt)).scalars()))


async def get_system(session: AsyncSession, contour: str, system_id: int) -> ItSystem:
    s = await session.get(ItSystem, system_id)
    if s is None or s.contour != contour:
        raise AppError(404, "ИТ-система не найдена")
    return s


async def system_out(session: AsyncSession, contour: str, s: ItSystem) -> dict[str, Any]:
    return (await systems_out(session, contour, [s]))[0]


def _log(
    contour: str,
    user: User,
    key: str,
    fld: str,
    old: Any,
    new: Any,
    comment: str | None = None,
) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=ENTITY,
        entity_key=key,
        field=fld,
        old_value=None if old is None else str(old),
        new_value=None if new is None else str(new),
        comment=comment,
    )


async def create_system(
    session: AsyncSession, contour: str, data: dict[str, Any], user: User
) -> dict[str, Any]:
    if await _name_taken(session, contour, data["name"]):
        raise _conflict()
    s = ItSystem(contour=contour, **{f: data.get(f) for f in FIELDS})
    session.add(s)
    session.add(_log(contour, user, data["name"], "created", None, data["name"]))
    await session.commit()
    await session.refresh(s)
    log.info("it_system_created", extra={"contour": contour, "it_system_id": s.id})
    return await system_out(session, contour, s)


async def update_system(
    session: AsyncSession, contour: str, system_id: int, data: dict[str, Any], user: User
) -> dict[str, Any]:
    """data — только переданные поля (PATCH)."""
    s = await get_system(session, contour, system_id)
    if "name" in data and await _name_taken(session, contour, data["name"], s.id):
        raise _conflict()
    changed = []
    for fld in EDITABLE:
        if fld in data and data[fld] != getattr(s, fld):
            session.add(_log(contour, user, s.name, fld, getattr(s, fld), data[fld]))
            setattr(s, fld, data[fld])
            changed.append(fld)
    if changed:
        await session.commit()
        await session.refresh(s)
        log.info(
            "it_system_updated",
            extra={"contour": contour, "it_system_id": s.id, "fields": changed},
        )
    return await system_out(session, contour, s)


async def delete_system(
    session: AsyncSession, contour: str, system_id: int, user: User
) -> dict[str, Any]:
    """Есть связи (касание функционала или выбор в процессе) — деактивация, иначе удаление."""
    s = await get_system(session, contour, system_id)
    linked = (
        await session.execute(
            select(
                exists().where(ItSystemFunction.it_system_id == s.id)
                | exists().where(ProcessItSystem.it_system_id == s.id)
            )
        )
    ).scalar_one()
    if linked:
        if s.is_active:
            session.add(_log(contour, user, s.name, "is_active", True, False))
            s.is_active = False
    else:
        session.add(_log(contour, user, s.name, "deleted", s.name, None))
        await session.delete(s)
    await session.commit()
    log.info(
        "it_system_deleted",
        extra={"contour": contour, "it_system_id": system_id, "deactivated": linked},
    )
    return {"id": system_id, "deleted": not linked, "is_active": False}


async def _check_numbers(session: AsyncSession, contour: str, numbers: Iterable[str]) -> list[str]:
    """Номера, которых нет в текущем перечне процессов контура."""
    names = await process_names(session, contour)
    return [n for n in numbers if n not in names]


def _normalize_functions(items: list[dict[str, Any]]) -> dict[str, str | None]:
    out: dict[str, str | None] = {}
    for it in items:
        number = normalize_number(it["process_number"])
        if number in out:
            raise AppError(422, f"Повтор № БП: {number}")
        out[number] = (it.get("note") or "").strip() or None
    return out


async def _replace_functions(
    session: AsyncSession, s: ItSystem, wanted: dict[str, str | None]
) -> tuple[str | None, str | None] | None:
    """Заменить касание функционала; (было, стало) номерами — если набор изменился."""
    old = {
        f.process_number: f.note
        for f in (
            await session.execute(
                select(ItSystemFunction).where(ItSystemFunction.it_system_id == s.id)
            )
        ).scalars()
    }
    if old == wanted:
        return None
    await session.execute(delete(ItSystemFunction).where(ItSystemFunction.it_system_id == s.id))
    session.add_all(
        ItSystemFunction(it_system_id=s.id, process_number=n, note=note)
        for n, note in wanted.items()
    )
    return _fmt_numbers(old), _fmt_numbers(wanted)


async def set_functions(
    session: AsyncSession,
    contour: str,
    system_id: int,
    items: list[dict[str, Any]],
    user: User,
) -> dict[str, Any]:
    s = await get_system(session, contour, system_id)
    wanted = _normalize_functions(items)
    unknown = await _check_numbers(session, contour, wanted)
    if unknown:
        raise AppError(422, "Нет в перечне процессов: " + ", ".join(unknown[:20]))
    diff = await _replace_functions(session, s, wanted)
    if diff:
        session.add(_log(contour, user, s.name, "functions", *diff))
        await session.commit()
        log.info(
            "it_system_functions_set",
            extra={"contour": contour, "it_system_id": s.id, "count": len(wanted)},
        )
    return await system_out(session, contour, s)


# ---------- импорт ----------


@dataclass
class ParsedSystem:
    row: int
    values: dict[str, str | None]
    processes: list[str] | None  # None — колонки «Процессы» нет в файле


@dataclass
class ParsedSystems:
    rows: list[ParsedSystem] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)
    columns: set[str] = field(default_factory=set)


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower())


def _find_columns(row: tuple[Any, ...]) -> dict[str, int]:
    heads = [_head(c) for c in row]
    found: dict[str, int] = {}
    for fld, names in _COLUMNS.items():
        for i, h in enumerate(heads):
            if any(h.startswith(n) for n in names):
                found[fld] = i
                break
    return found


def parse_systems_xlsx(data: bytes) -> ParsedSystems:
    rows = find_sheet_rows(data, SHEET, lambda r: "name" in _find_columns(r))
    if rows is None:
        raise XlsxError("В файле не найден лист с колонкой «Наименование»")
    (_, header), *body = rows
    cols = _find_columns(header)
    parsed = ParsedSystems(columns=set(cols))
    seen: set[str] = set()
    for row_no, row in body:

        def cell(name: str, row: tuple[Any, ...] = row) -> str | None:
            i = cols.get(name)
            return (clean(row[i]) or None) if i is not None and i < len(row) else None

        name = re.sub(r"\s+", " ", cell("name") or "")
        if not name:
            parsed.errors.append({"row": row_no, "name": None, "error": "Нет наименования"})
            continue
        if len(name) > NAME_MAX:
            parsed.errors.append(
                {
                    "row": row_no,
                    "name": name[:NAME_MAX],
                    "error": f"Наименование длиннее {NAME_MAX} символов",
                }
            )
            continue
        if name.lower() in seen:
            parsed.errors.append({"row": row_no, "name": name, "error": "Повтор наименования"})
            continue
        seen.add(name.lower())
        values: dict[str, str | None] = {"name": name}
        for fld in FIELDS[1:]:
            if fld in cols:
                values[fld] = cell(fld)
        for fld, limit in (("vendor", VENDOR_MAX), ("kind", KIND_MAX)):
            v = values.get(fld)
            if v is not None and len(v) > limit:
                values[fld] = v[:limit]
        processes = None
        if "processes" in cols:
            raw = cell("processes") or ""
            processes = list(
                dict.fromkeys(n for n in (normalize_number(p) for p in _SPLIT.split(raw)) if n)
            )
        parsed.rows.append(ParsedSystem(row=row_no, values=values, processes=processes))
    return parsed


async def import_systems(
    session: AsyncSession, contour: str, file_name: str, data: bytes, user: User
) -> dict[str, Any]:
    """Сверка по наименованию (без учёта регистра): новые создаются, у найденных обновляются
    поля из колонок файла. Колонка «Процессы» задаёт касание функционала целиком (заметки
    сохраняются у оставшихся номеров); номера вне перечня пропускаются с ошибкой строки."""
    check_upload(file_name, data)
    try:
        parsed = await asyncio.to_thread(parse_systems_xlsx, data)
    except XlsxError:
        raise
    except Exception as exc:  # текст исключения не пишем: может содержать данные файла
        log.error("it_system_import_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать файл ИТ-систем", 400) from None
    if not parsed.rows and not parsed.errors:
        raise XlsxError("В файле нет строк с ИТ-системами")

    existing = {
        s.name.lower(): s
        for s in (
            await session.execute(select(ItSystem).where(ItSystem.contour == contour))
        ).scalars()
    }
    names = await process_names(session, contour)
    report: dict[str, Any] = {"new": [], "updated": [], "unchanged": 0, "errors": parsed.errors}
    for r in parsed.rows:
        name = r.values["name"] or ""
        s = existing.get(name.lower())
        changed: list[str] = []
        if s is None:
            s = ItSystem(contour=contour, **r.values)
            session.add(s)
            await session.flush()
            session.add(_log(contour, user, name, "created", None, name, IMPORT_COMMENT))
        else:
            for fld, v in r.values.items():
                if getattr(s, fld) != v:
                    session.add(_log(contour, user, name, fld, getattr(s, fld), v, IMPORT_COMMENT))
                    setattr(s, fld, v)
                    changed.append(fld)
        if r.processes is not None:
            unknown = [n for n in r.processes if n not in names]
            if unknown:
                report["errors"].append(
                    {
                        "row": r.row,
                        "name": name,
                        "error": "Нет в перечне процессов: " + ", ".join(unknown[:20]),
                    }
                )
            notes = {
                f.process_number: f.note
                for f in (
                    await session.execute(
                        select(ItSystemFunction).where(ItSystemFunction.it_system_id == s.id)
                    )
                ).scalars()
            }
            wanted = {n: notes.get(n) for n in r.processes if n in names}
            diff = await _replace_functions(session, s, wanted)
            if diff:
                session.add(_log(contour, user, name, "functions", *diff, IMPORT_COMMENT))
                changed.append("functions")
        if s.name.lower() not in existing:
            existing[s.name.lower()] = s
            report["new"].append({"id": s.id, "name": name})
        elif changed:
            report["updated"].append({"id": s.id, "name": name, "fields": changed})
        else:
            report["unchanged"] += 1
    await session.commit()
    report["errors"].sort(key=lambda e: e["row"])
    log.info(
        "it_system_import",
        extra={
            "contour": contour,
            "rows": len(parsed.rows),
            "new": len(report["new"]),
            "updated": len(report["updated"]),
            "errors": len(report["errors"]),
        },
    )
    return report
