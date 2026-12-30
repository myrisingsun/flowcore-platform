"""Роли процесса «исполняет», «участвует», «информируется» (спринт 57, ADR-46).

Набор ролей процесса — пары (код роли, ключ должности) в process_role; на роль — сколько угодно
должностей, у должности может быть несколько ролей. Владельца в наборе нет: он — поле owner_key
карточки, поэтому всегда один. Типам (уровень 1) роли не ставятся. ФИО не хранится: текст
собирается при чтении из последней загрузки оргструктуры (services.process_roles). Должность,
которой в ней нет, остаётся в наборе с in_orgchart = false; добавить такую нельзя. Ключи-братья
слитой должности — одна должность. Номер процесса — без FK: удаление процесса строки не
трогает.

Правка — через карточку (services.process_edit, версии). Лист «Роли» карты заменяет роли
процессов перечня: процесс без строк остаётся без ролей, роли номеров вне перечня не
трогаются, листа нет — роли не меняются, ошибка в любой строке — лист не применяется;
снимаемые роли входят в отпечаток подтверждения удалений загрузки.
Заполнение из функциональной матрицы добавляет «участвует» должностям без роли в процессе.
Все изменения — под блокировкой перечня контура.

ПДн: в логи, change_log, тексты ошибок и отчёт загрузки идут только номера процессов, коды
ролей и ошибок и счётчики."""

import re
from collections import Counter
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from functools import cache
from typing import Any

from sqlalchemy import delete, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    ChangeLog,
    FmImport,
    FmRow,
    FmRowProcess,
    Position,
    Process,
    ProcessRole,
    User,
)
from app.domain.process_roles import is_vacant, role_text
from app.domain.reference import EMPTY_BLOCK, block_key, clean, label_match_key
from app.services.fm_import import PARTICIPANT as FM_PARTICIPANT
from app.services.process_import import (
    clean_name,
    contour_lock,
    depth_of,
    is_valid_number,
    normalize_number,
    number_key,
)
from app.services.process_roles import (
    LabelIndex,
    MergedPosition,
    key_label,
    label_index,
    label_text,
    merged_positions,
)
from app.services.xlsx import find_sheet_rows, first_row_number

log = get_logger(__name__)

ENTITY = "process"
FIELD = "roles"  # поле процесса: change_log, process_edit
OWNER = "owner"
# код роли -> подпись листа Excel; порядок — старшинство ролей
LABELS: dict[str, str] = {
    "executor": "Исполняет",
    "participant": "Участвует",
    "informed": "Информируется",
}
PARTICIPANT = "participant"
MAX_ROLES = 1000  # ролей у процесса: предел тела запроса и строк листа Excel
# длина ячейки «Должность»: подпись — должность и блок до 300, департамент до 200 символов
MAX_LABEL = 1000

OWNER_ROLE = (
    "Владелец задаётся отдельным полем «Владелец»: роль «владеет» в набор ролей не добавляется"
)
NO_POSITION = "Должность не найдена в текущей оргструктуре контура"
TWICE = "Должность указана в одной роли дважды"
TYPE_ROLES = "Тип процессов не может иметь ролей"
NO_MATRIX = (
    "В этом контуре функциональная матрица не связана с должностями: заполните роли в карточке "
    "процесса или загрузкой карты из Excel"
)

Pair = tuple[str, str]  # (код роли, ключ должности)
Positions = dict[str, MergedPosition]


# --- чтение ---------------------------------------------------------------------------------


def _identity(key: str, positions: Positions) -> tuple[str, ...]:
    """Должность ключа: (департамент, блок, название) — у ключей-братьев одна. Ключа нет
    в оргструктуре — по его частям «департамент|блок|должность»."""
    pos = positions.get(key)
    if pos is not None:
        return pos.department, pos.block, pos.name
    parts = key.split("|")
    if len(parts) != 3:
        return (key,)
    return parts[0], block_key(parts[1]) or EMPTY_BLOCK, parts[2]


def _label(key: str, positions: Positions) -> str:
    return key_label(key, positions) or key


async def _rows(
    session: AsyncSession, contour: str, number: str | None = None
) -> list[ProcessRole]:
    stmt = select(ProcessRole).where(ProcessRole.contour == contour)
    if number is not None:
        stmt = stmt.where(ProcessRole.process_number == number)
    return list((await session.execute(stmt.order_by(ProcessRole.id))).scalars())


def _ordered(pairs: Iterable[Pair], positions: Positions) -> list[Pair]:
    """Порядок ролей процесса: старшинство роли, затем подпись должности."""
    rank = list(LABELS)
    return sorted(pairs, key=lambda p: (rank.index(p[0]), _label(p[1], positions).casefold(), p[1]))


def _role_out(role: str, key: str, positions: Positions) -> dict[str, Any]:
    pos = positions.get(key)
    fios = [fio for _, _, fio in pos.rows] if pos else []
    name = pos.name if pos else _identity(key, positions)[-1]
    return {
        "role": role,
        "position_key": key,
        "keys": list(pos.keys) if pos else [key],
        "position": name,
        "label": _label(key, positions),
        "text": role_text(name, fios) if pos else name,
        "in_orgchart": pos is not None,
        "vacant": pos is not None and all(is_vacant(fio) for fio in fios),
    }


async def process_roles(
    session: AsyncSession, contour: str, number: str | None = None
) -> dict[str, list[dict[str, Any]]]:
    """Номер процесса -> его роли по порядку. text содержит ФИО (ADR-15) — не в логи."""
    grouped: dict[str, list[Pair]] = {}
    for row in await _rows(session, contour, number):
        grouped.setdefault(row.process_number, []).append((row.role, row.position_key))
    keys = {key for pairs in grouped.values() for _, key in pairs}
    positions = await merged_positions(session, contour, keys)
    return {
        n: [_role_out(role, key, positions) for role, key in _ordered(pairs, positions)]
        for n, pairs in grouped.items()
    }


async def _names(session: AsyncSession, contour: str) -> dict[str, str]:
    """Номер -> название процессов перечня."""
    rows = await session.execute(
        select(Process.number, Process.name).where(Process.contour == contour)
    )
    return {number: name for number, name in rows.all()}


async def list_process_roles(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Роли процессов контура: порядок номеров; process_missing — процесса нет в перечне."""
    found = await process_roles(session, contour)
    known = await _names(session, contour) if found else {}
    return [
        {"process_number": n, "roles": found[n], "process_missing": n not in known}
        for n in sorted(found, key=number_key)
    ]


async def list_owners_missing(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Процессы, чей владелец не найден в текущей оргструктуре: ключа нет в последней загрузке
    или владелец — текст без должности (position_key = null). Без владельца — не входят."""
    rows = (
        await session.execute(
            select(Process.number, Process.owner_key).where(
                Process.contour == contour,
                or_(Process.owner_key.is_not(None), Process.owner.is_not(None)),
            )
        )
    ).all()
    positions = await merged_positions(session, contour, {key for _, key in rows if key})
    return [
        {
            "process_number": number,
            "position_key": key,
            "label": _label(key, positions) if key else None,
        }
        for number, key in sorted(rows, key=lambda r: number_key(r[0]))
        if key not in positions
    ]


async def count_roles(session: AsyncSession, contour: str, numbers: Iterable[str]) -> int:
    """Сколько ролей у номеров (сводка влияния удаления ветки)."""
    stmt = select(func.count()).where(
        ProcessRole.contour == contour, ProcessRole.process_number.in_(list(numbers))
    )
    return int((await session.execute(stmt)).scalar_one())


# --- запись ---------------------------------------------------------------------------------


def _counts(added: Iterable[Pair], removed: Iterable[Pair]) -> str:
    """Комментарий change_log: «executor +2 −1; informed +1 −0»."""
    plus, minus = Counter(r for r, _ in added), Counter(r for r, _ in removed)
    return "; ".join(f"{r} +{plus[r]} −{minus[r]}" for r in LABELS if plus[r] or minus[r])


def _journal(contour: str, user_id: Any, number: str, comment: str) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user_id,
        entity=ENTITY,
        entity_key=number,
        field=FIELD,
        old_value=None,
        new_value=None,
        comment=comment,
    )


async def _write(
    session: AsyncSession,
    contour: str,
    number: str,
    added: Collection[Pair],
    removed: Collection[Pair],
    user_id: Any,
) -> None:
    """Разница набора процесса (без commit)."""
    if removed:
        await session.execute(
            delete(ProcessRole).where(
                ProcessRole.contour == contour,
                ProcessRole.process_number == number,
                tuple_(ProcessRole.role, ProcessRole.position_key).in_(list(removed)),
            )
        )
    session.add_all(
        ProcessRole(
            contour=contour, process_number=number, role=role, position_key=key, created_by=user_id
        )
        for role, key in sorted(added)
    )
    await session.flush()


def _keeper(pairs: Iterable[Pair], positions: Positions) -> Callable[[str, str], str]:
    """(роль, ключ) -> сохранённый в этой роли ключ той же должности: выбор по ключу-брату
    набор не меняет. Сохранённый ключ, которого в оргструктуре уже нет, действующим
    не подменяет."""
    stored = set(pairs)
    same: dict[tuple[str, tuple[str, ...]], str] = {}
    for role, key in stored:
        if key in positions:
            same.setdefault((role, _identity(key, positions)), key)

    def keep(role: str, key: str) -> str:
        if (role, key) in stored or key not in positions:
            return key
        return same.get((role, _identity(key, positions)), key)

    return keep


def _version(pairs: Iterable[Pair], positions: Positions) -> str | None:
    """Значение версии истории правок: строка на роль — «executor: Должность — Блок —
    Департамент»."""
    lines = [f"{role}: {_label(key, positions)}" for role, key in _ordered(pairs, positions)]
    return "\n".join(lines) or None


async def set_process_roles(
    session: AsyncSession,
    contour: str,
    number: str,
    items: Sequence[Mapping[str, str]],
    user: User,
) -> tuple[str | None, str | None, str] | None:
    """Набор ролей процесса из карточки (без commit): (было, стало, счётчики) для истории правок
    и журнала или None — без изменений. 422 — роль «владеет», тип процессов, должность дважды
    в одной роли, новая пара с должностью вне текущей оргструктуры контура."""
    if any(i["role"] == OWNER for i in items):
        raise AppError(422, OWNER_ROLE)
    if items and depth_of(number) == 1:
        raise AppError(422, TYPE_ROLES)
    current = {(r.role, r.position_key) for r in await _rows(session, contour, number)}
    positions = await merged_positions(
        session, contour, {i["position_key"] for i in items} | {key for _, key in current}
    )
    seen = {(i["role"], _identity(i["position_key"], positions)) for i in items}
    if len(seen) != len(items):
        raise AppError(422, TWICE)
    keep = _keeper(current, positions)
    wanted = {(i["role"], keep(i["role"], i["position_key"])) for i in items}
    added, removed = wanted - current, current - wanted
    if any(key not in positions for _, key in added):
        raise AppError(422, NO_POSITION)
    if not added and not removed:
        return None
    await _write(session, contour, number, added, removed, user.id)
    return _version(current, positions), _version(wanted, positions), _counts(added, removed)


# --- заполнение из функциональной матрицы ---------------------------------------------------


async def fill_from_matrix(
    session: AsyncSession, contour: str, user: User, dry_run: bool
) -> dict[str, Any]:
    """«Участвует» — участникам функциональной матрицы, у которых в процессе ещё нет никакой
    роли, в том числе владельца. Берутся действующие строки матрицы (последняя загрузка номера
    строки, как в карточке должности) и должности с этим номером (positions.fm_row_n). Прежние
    роли не меняются. dry_run — тот же расчёт без записи; применение считает заново под
    блокировкой. Пропущенное — счётчиками: rows_unlinked — строк матрицы с участием, к которым
    не привязана ни одна должность; positions_missing — должностей, которых нет в текущей
    оргструктуре; processes_missing — номеров, которых нет в перечне; type_links — связей строк
    матрицы с типами процессов (уровень 1, ролей не имеют). Контур без привязки
    матрицы к должностям (УК) — 422."""
    if contour != DEVELOPER:
        raise AppError(422, NO_MATRIX)
    if not dry_run:
        await contour_lock(session, contour)
    latest = (
        select(FmRow.id, FmRow.n)
        .join(FmImport, FmImport.id == FmRow.import_id)
        .where(FmImport.contour == contour)
        .ext(distinct_on(FmRow.n))
        .order_by(FmRow.n, FmRow.import_id.desc())
        .subquery()
    )
    links = (
        await session.execute(
            select(latest.c.n, FmRowProcess.process_number, Position.key)
            .join(FmRowProcess, FmRowProcess.fm_row_id == latest.c.id)
            .outerjoin(Position, (Position.contour == contour) & (Position.fm_row_n == latest.c.n))
            .where(FmRowProcess.role == FM_PARTICIPANT)
            .order_by(Position.id)
        )
    ).all()
    names = await _names(session, contour)
    owners = (
        await session.execute(
            select(Process.number, Process.owner_key).where(
                Process.contour == contour, Process.owner_key.is_not(None)
            )
        )
    ).all()
    held = [(n, key) for n, key in owners if key]
    held += [(r.process_number, r.position_key) for r in await _rows(session, contour)]
    positions = await merged_positions(
        session, contour, {key for _, key in held} | {key for _, _, key in links if key}
    )
    taken = {(n, _identity(key, positions)) for n, key in held}
    added: dict[str, list[str]] = {}
    for _, number, key in links:
        if key is None or key not in positions or number not in names or depth_of(number) == 1:
            continue
        who = (number, _identity(key, positions))
        if who not in taken:
            taken.add(who)
            added.setdefault(number, []).append(key)
    numbers = sorted(added, key=number_key)
    out = {
        "roles": sum(len(keys) for keys in added.values()),
        "processes": len(added),
        "rows_unlinked": len({n for n, _, key in links if key is None}),
        "positions_missing": len({k for _, _, k in links if k and k not in positions}),
        "processes_missing": len({n for _, n, _ in links if n not in names}),
        "type_links": len({(n, p) for n, p, _ in links if p in names and depth_of(p) == 1}),
    }
    if not dry_run and added:
        for number in numbers:
            pairs = [(PARTICIPANT, key) for key in added[number]]
            await _write(session, contour, number, pairs, [], user.id)
            comment = f"заполнение из матрицы: {_counts(pairs, [])}"
            session.add(_journal(contour, user.id, number, comment))
        await session.commit()
    log.info(
        "process_roles_fill_preview" if dry_run else "process_roles_fill",
        extra={"contour": contour, "user_id": str(user.id), **out},
    )
    items = [
        {
            "process_number": number,
            "process_name": names[number],
            "position_key": key,
            "label": _label(key, positions),
        }
        for number in numbers
        for _, key in _ordered([(PARTICIPANT, k) for k in added[number]], positions)
    ]
    return {**out, "items": items}


# --- лист Excel «Роли» ----------------------------------------------------------------------

SHEET = "Роли"
# поле -> заголовок столбца (порядок выгрузки); «Процесс — название» — справочный
TITLES: dict[str, str] = {
    "process_number": "Процесс (№ БП)",
    "process_name": "Процесс — название",
    "position": "Должность",
    "role": "Роль",
}
_REQUIRED = ("process_number", "position", "role")


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower()).replace("ё", "е")


_HEADS = {_head(title): fld for fld, title in TITLES.items()}
_ROLE_BY_TEXT = {**{_head(label): code for code, label in LABELS.items()}, **{c: c for c in LABELS}}
_OWNER_TEXTS = {"владеет", "владелец", OWNER}


def _columns(row: tuple[Any, ...]) -> dict[str, int]:
    found: dict[str, int] = {}
    for i, cell in enumerate(row):
        fld = _HEADS.get(_head(cell))
        if fld is not None:
            found.setdefault(fld, i)
    return found


@dataclass
class SheetRow:
    row: int  # строка листа Excel
    number: str
    position: str  # подпись должности (label_text)
    role: str


@dataclass
class ParsedRoles:
    rows: list[SheetRow] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)  # {row, code}


def parse_row(row: int, raw: Mapping[str, Any]) -> SheetRow | str:
    """Строка листа или код ошибки (без значений ячеек). Номер и роль — только текст: 1.2,
    ставшее в Excel числом или датой, — уже не тот номер."""
    number = raw.get("process_number")
    if number is not None and not isinstance(number, str):
        return "number_not_text"
    number = normalize_number(number)
    if not is_valid_number(number):
        return "bad_number"
    if depth_of(number) == 1:
        return "type_role"
    cell = raw.get("position")
    if isinstance(cell, str) and len(cell) > MAX_LABEL:
        return "unknown_position"  # до разбора текста: подписи такой длины не бывает
    position = label_text(clean_name(cell))
    if not position:
        return "no_position"
    typed = raw.get("role")
    if typed is not None and not isinstance(typed, str):
        return "role_not_text"
    text = _head(typed)
    if not text:
        return "no_role"
    if text in _OWNER_TEXTS:
        return "owner_role"
    role = _ROLE_BY_TEXT.get(text)
    return SheetRow(row, number, position, role) if role else "bad_role"


def parse_roles_xlsx(data: bytes) -> ParsedRoles | None:
    """Строки листа «Роли» (ищется по шапке, сначала — с этим названием); листа нет — None.
    Лист с этим названием без распознанной шапки — ошибка bad_header."""
    found = find_sheet_rows(data, SHEET, lambda r: all(f in _columns(r) for f in _REQUIRED))
    if found is None:
        first = first_row_number(data, SHEET)
        if first is None:
            return None
        return ParsedRoles(errors=[{"row": first, "code": "bad_header"}])
    (_, header), *body = found
    cols = _columns(header)
    parsed = ParsedRoles()
    for row_no, row in body:
        item = parse_row(row_no, {f: row[i] if i < len(row) else None for f, i in cols.items()})
        if isinstance(item, str):
            parsed.errors.append({"row": row_no, "code": item})
        else:
            parsed.rows.append(item)
    return parsed


def _resolve(
    items: Sequence[SheetRow],
    stored: Sequence[str],
    gone: Collection[str],
    positions: Positions,
    index: LabelIndex,
    match_key: Callable[[str], str],
) -> list[str | None]:
    """Ключи должностей строк одной роли процесса; None — подпись подходит к нескольким
    должностям, "" — ни к одной. stored — сохранённые ключи этой роли, gone — подписи пропавших
    из оргструктуры должностей процесса в любой роли: такую подпись добавить нельзя, и похожей
    действующей она не подменяется. Сначала точный текст:
    подпись сохранённой должности (в том числе пропавшей из оргструктуры), затем должности
    последней загрузки; потом — как у владельца, без учёта регистра, тире и скобок
    (label_match_key). match_key — label_match_key с памятью на весь лист."""
    by_text: dict[str, list[str]] = {}
    by_match: dict[str, list[str]] = {}
    for key in stored:
        label = label_text(_label(key, positions))
        by_text.setdefault(label, []).append(key)
        by_match.setdefault(match_key(label), []).append(key)
    asked = Counter(item.position for item in items)
    used: Counter[str] = Counter()
    out: list[str | None] = []
    for item in items:
        text = item.position
        same = by_text.get(text, [])
        if same:
            # одинаковые подписи: столько же строк, сколько сохранено, — те же должности
            if len(same) == asked[text]:
                out.append(same[used[text]])
            elif len(same) == 1 and index.exact.get(text, text) is not None:
                out.append(same[0])  # лишняя строка той же должности — повтор
            else:
                out.append(None)
            used[text] += 1
            continue
        if text in index.exact:
            out.append(index.exact[text])
            continue
        if text in gone:
            out.append("")
            continue
        match = match_key(text)
        near = by_match.get(match, [])
        found = index.by_label.get(match, "")
        out.append(near[0] if found == "" and len(near) == 1 else found)
    return out


@dataclass
class RolePlan:
    """Разница листа «Роли» с ролями контура."""

    report: dict[str, Any]
    changes: dict[str, tuple[set[Pair], set[Pair]]] = field(default_factory=dict)  # +, −
    removed_ids: list[int] = field(default_factory=list)  # снимаемые роли: в отпечаток удалений


async def plan_import(
    session: AsyncSession, contour: str, parsed: ParsedRoles | None, numbers: Collection[str]
) -> RolePlan:
    """numbers — номера перечня после загрузки: лист заменяет роли только этих процессов,
    процесс без строк остаётся без ролей; строка с другим номером — ошибка no_process, строки
    процесса сверх MAX_ROLES — too_many, до сопоставления должностей. Ошибка в любой строке —
    план пуст (applied = false). Вызывать под блокировкой перечня."""
    changed: list[dict[str, Any]] = []
    report: dict[str, Any] = {
        "sheet": parsed is not None,
        "applied": False,
        "added": 0,
        "removed": 0,
        "processes_changed": 0,
        "changed": changed,
        "errors": [],
    }
    plan = RolePlan(report)
    if parsed is None:
        return plan
    errors = list(parsed.errors)
    current: dict[str, set[Pair]] = {}
    ids: dict[tuple[str, Pair], int] = {}
    for r in await _rows(session, contour):
        if r.process_number in numbers:
            current.setdefault(r.process_number, set()).add((r.role, r.position_key))
            ids[r.process_number, (r.role, r.position_key)] = r.id
    keys = {key for pairs in current.values() for _, key in pairs}
    positions = await merged_positions(session, contour, keys)
    index = await label_index(session, contour)
    groups: dict[Pair, list[SheetRow]] = {}  # (номер, роль) -> строки
    lines: Counter[str] = Counter()  # строк у процесса
    for item in parsed.rows:
        lines[item.number] += 1
        if item.number not in numbers:
            errors.append({"row": item.row, "code": "no_process"})
        elif lines[item.number] > MAX_ROLES:
            errors.append({"row": item.row, "code": "too_many"})
        else:
            groups.setdefault((item.number, item.role), []).append(item)
    resolved: list[tuple[SheetRow, str]] = []
    match_key = cache(label_match_key)
    gone = {
        n: {label_text(_label(key, positions)) for _, key in pairs if key not in positions}
        for n, pairs in current.items()
    }
    for (number, role), items in groups.items():
        stored = [k for r, k in _ordered(current.get(number, ()), positions) if r == role]
        found = _resolve(items, stored, gone.get(number, ()), positions, index, match_key)
        for item, key in zip(items, found, strict=True):
            if key:
                resolved.append((item, key))
            else:
                code = "ambiguous_position" if key is None else "unknown_position"
                errors.append({"row": item.row, "code": code})
    positions = await merged_positions(session, contour, keys | {key for _, key in resolved})
    wanted: dict[str, set[Pair]] = {}
    seen: set[tuple[str, str, tuple[str, ...]]] = set()
    keepers = {n: _keeper(current.get(n, ()), positions) for n, _ in groups}
    for item, key in sorted(resolved, key=lambda x: x[0].row):
        who = (item.number, item.role, _identity(key, positions))
        pairs = wanted.setdefault(item.number, set())
        if who in seen:
            errors.append({"row": item.row, "code": "duplicate"})
        else:
            seen.add(who)
            pairs.add((item.role, keepers[item.number](item.role, key)))
    report["errors"] = sorted(errors, key=lambda e: e["row"])
    if errors:
        return plan
    for number in sorted(current.keys() | wanted.keys(), key=number_key):
        old, new = current.get(number, set()), wanted.get(number, set())
        if old != new:
            plan.changes[number] = (new - old, old - new)
            plan.removed_ids += [ids[number, pair] for pair in old - new]
            changed.append({"number": number, "added": len(new - old), "removed": len(old - new)})
    report["applied"] = True
    report["processes_changed"] = len(changed)
    report["added"] = sum(c["added"] for c in changed)
    report["removed"] = sum(c["removed"] for c in changed)
    return plan


async def apply_import(session: AsyncSession, contour: str, plan: RolePlan, user_id: Any) -> None:
    """Запись ролей из файла; журнал — по строке на изменённый процесс (без commit)."""
    for number, (added, removed) in plan.changes.items():
        await _write(session, contour, number, added, removed, user_id)
        comment = f"загрузка карты: {_counts(added, removed)}"
        session.add(_journal(contour, user_id, number, comment))


async def sheet_lines(
    session: AsyncSession, contour: str, names: Mapping[str, str]
) -> list[list[Any]]:
    """Строки листа «Роли» выгрузки (порядок TITLES): роли процессов перечня names (номер ->
    название) в порядке номеров; должность — подписью, без ФИО."""
    grouped: dict[str, list[Pair]] = {}
    for r in await _rows(session, contour):
        if r.process_number in names:
            grouped.setdefault(r.process_number, []).append((r.role, r.position_key))
    positions = await merged_positions(
        session, contour, {key for pairs in grouped.values() for _, key in pairs}
    )
    return [
        [number, names[number], _label(key, positions), LABELS[role]]
        for number in sorted(grouped, key=number_key)
        for role, key in _ordered(grouped[number], positions)
    ]
