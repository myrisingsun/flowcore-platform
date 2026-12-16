"""Контрольные точки процессной модели (спринт 38, ADR-28).

Справочник control_point контура: название (уникально по name_key), вид — «Веха», «Контроль»
или «Решение», описание; одна точка может стоять у нескольких процессов. Привязка
process_control_point: номер процесса без FK (удаление процесса привязку не трогает —
«разрыв», process_missing), точка, ответственная должность ключом (пусто — владелец процесса),
примечание, порядок точек процесса. Одна точка у процесса — один раз; типам (уровень 1) точки
не ставятся. Удаление точки с привязками — только с подтверждением (confirm), привязки
удаляются вместе с ней. Изменения — под блокировкой перечня контура
(process_import.contour_lock).

Лист Excel «Контрольные точки» (выгрузка карты и загрузка перечня) — строка на привязку:
лист заменяет привязки контура (естественный ключ — номер процесса и name_key точки),
справочник только пополняется и обновляется (вид и описание — если указаны). Ошибка в любой
строке — привязки и справочник не меняются.

Названия, описания и примечания — свободные тексты (могут содержать ФИО): в логи,
change_log, тексты ошибок и отчёт загрузки не попадают — только id, номера процессов, коды
ошибок и счётчики.
"""

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import ChangeLog, ControlPoint, Process, ProcessControlPoint, User
from app.domain.process_roles import role_text
from app.domain.reference import clean
from app.services.process_import import (
    RoleContext,
    clean_name,
    clean_text,
    contour_lock,
    depth_of,
    is_valid_number,
    normalize_number,
    number_key,
    resolve_role,
)
from app.services.process_roles import key_label, label_index, merged_positions
from app.services.xlsx import find_sheet_rows, first_row_number

log = get_logger(__name__)

ENTITY = "control_point"
PROCESS_ENTITY = "process"
FIELD = "control_point"  # поле записи change_log процесса о его привязках
SHEET = "Контрольные точки"
# вид точки: код -> подпись (интерфейс, лист Excel)
KINDS: dict[str, str] = {"milestone": "Веха", "control": "Контроль", "decision": "Решение"}
NAME_MAX = 200
DESCRIPTION_MAX = 2000
NOTE_MAX = 2000
MAX_POINTS = 50  # точек у процесса
_VALUES = ("name", "kind", "description")
_LINK_VALUES = ("responsible_key", "note", "sort")

NOT_FOUND = "Контрольная точка не найдена"
DUPLICATE = "Такая контрольная точка уже есть"
NO_POSITION = "Должность не найдена в оргструктуре"


def name_key(name: str) -> str:
    """Нормализованное название точки для уникальности в контуре и сопоставления строк листа:
    trim, пробельные символы подряд — один пробел, casefold. Единственное место расчёта
    name_key точки."""
    return " ".join(name.split()).casefold()


def _journal(
    contour: str, user: User, entity: str, key: str, fld: str, comment: str | None
) -> ChangeLog:
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=entity,
        entity_key=key,
        field=fld,
        old_value=None,
        new_value=None,
        comment=comment,
    )


# --- чтение ---------------------------------------------------------------------------------


async def _uses(session: AsyncSession, contour: str) -> dict[int, int]:
    """id точки -> число её привязок в контуре."""
    rows = await session.execute(
        select(ProcessControlPoint.control_point_id, func.count())
        .where(ProcessControlPoint.contour == contour)
        .group_by(ProcessControlPoint.control_point_id)
    )
    return {point_id: int(n) for point_id, n in rows.all()}


def _point_out(point: ControlPoint, uses: int) -> dict[str, Any]:
    return {
        "id": point.id,
        "name": point.name,
        "kind": point.kind,
        "description": point.description,
        "sort": point.sort,
        "uses": uses,
    }


async def _contour_points(session: AsyncSession, contour: str) -> list[ControlPoint]:
    rows = await session.execute(
        select(ControlPoint)
        .where(ControlPoint.contour == contour)
        .order_by(ControlPoint.sort, ControlPoint.id)
    )
    return list(rows.scalars())


async def list_points(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Справочник контура по порядку (sort, id) с числом привязок."""
    uses = await _uses(session, contour)
    return [_point_out(p, uses.get(p.id, 0)) for p in await _contour_points(session, contour)]


def _link_order(link: ProcessControlPoint) -> tuple[Any, ...]:
    return number_key(link.process_number), link.sort, link.id


async def _contour_links(
    session: AsyncSession, contour: str, number: str | None = None
) -> list[ProcessControlPoint]:
    """Привязки контура (number — только этого процесса): порядок номеров, затем sort, id."""
    stmt = select(ProcessControlPoint).where(ProcessControlPoint.contour == contour)
    if number is not None:
        stmt = stmt.where(ProcessControlPoint.process_number == number)
    return sorted((await session.execute(stmt)).scalars(), key=_link_order)


async def _known(session: AsyncSession, contour: str, numbers: Iterable[str]) -> set[str]:
    wanted = set(numbers)
    if not wanted:
        return set()
    found = await session.execute(
        select(Process.number).where(Process.contour == contour, Process.number.in_(wanted))
    )
    return set(found.scalars())


async def _links_out(
    session: AsyncSession, contour: str, links: list[ProcessControlPoint]
) -> list[dict[str, Any]]:
    """Ответ привязок: подпись ответственной должности и её текст «Должность — Фамилия
    И.О.» (как владелец в перечне, ADR-27; может содержать ФИО — не в логи) по текущей
    оргструктуре (ключа там нет — null) и признак «разрыва» (процесса нет в перечне)."""
    positions = await merged_positions(
        session, contour, {k for link in links if (k := link.responsible_key)}
    )
    known = await _known(session, contour, (link.process_number for link in links))
    out = []
    for link in links:
        pos = positions.get(link.responsible_key) if link.responsible_key else None
        out.append(
            {
                "id": link.id,
                "process_number": link.process_number,
                "control_point_id": link.control_point_id,
                "responsible_key": link.responsible_key,
                "responsible": pos.label if pos else None,
                "responsible_text": role_text(pos.name, [fio for _, _, fio in pos.rows])
                if pos
                else None,
                "note": link.note,
                "sort": link.sort,
                "process_missing": link.process_number not in known,
            }
        )
    return out


async def list_links(session: AsyncSession, contour: str) -> list[dict[str, Any]]:
    """Привязки контура: порядок номеров процессов, затем sort, id."""
    return await _links_out(session, contour, await _contour_links(session, contour))


async def count_links(session: AsyncSession, contour: str, numbers: Iterable[str]) -> int:
    """Число привязок контура на номерах (сводка влияния удаления ветки)."""
    stmt = select(func.count()).where(
        ProcessControlPoint.contour == contour,
        ProcessControlPoint.process_number.in_(list(numbers)),
    )
    return int((await session.execute(stmt)).scalar_one())


async def position_points(session: AsyncSession, contour: str, key: str) -> list[dict[str, Any]]:
    """Точки должности (окно должности): responsible — должность указана ответственной;
    owner — ответственный не указан, должность — владелец процесса (owner_key). Порядок
    номеров процессов, затем sort привязки. Слитая должность — по ключу запроса (братья
    объединяются на клиенте)."""
    rows = await session.execute(
        select(
            ProcessControlPoint,
            ControlPoint.name,
            ControlPoint.kind,
            Process.name,
            Process.map_code,
        )
        .join(
            ControlPoint,
            and_(
                ControlPoint.id == ProcessControlPoint.control_point_id,
                ControlPoint.contour == contour,
            ),
        )
        .outerjoin(
            Process,
            and_(
                Process.contour == ProcessControlPoint.contour,
                Process.number == ProcessControlPoint.process_number,
            ),
        )
        .where(
            ProcessControlPoint.contour == contour,
            or_(
                ProcessControlPoint.responsible_key == key,
                and_(ProcessControlPoint.responsible_key.is_(None), Process.owner_key == key),
            ),
        )
    )
    found = sorted(rows.all(), key=lambda r: _link_order(r[0]))
    return [
        {
            "process_number": link.process_number,
            "process_name": process_name,
            "map_code": map_code,
            "control_point_id": link.control_point_id,
            "name": name,
            "kind": kind,
            "via": "responsible" if link.responsible_key == key else "owner",
        }
        for link, name, kind, process_name, map_code in found
    ]


# --- справочник: создание, правка, удаление -------------------------------------------------


def _normalize(data: Mapping[str, Any]) -> dict[str, Any]:
    """Переданные поля запроса в значения точки: название — в одну строку, описание — как
    после выгрузки в Excel и загрузки обратно. Значения в текст ошибки не попадают."""
    out: dict[str, Any] = {}
    if "name" in data:
        out["name"] = clean_name(data["name"])
        if not out["name"]:
            raise AppError(422, "Укажите название контрольной точки")
        if len(out["name"]) > NAME_MAX:
            raise AppError(422, "Название контрольной точки слишком длинное")
    if "kind" in data:
        if data["kind"] not in KINDS:
            raise AppError(422, "Вид точки — веха, контроль или решение")
        out["kind"] = data["kind"]
    if "description" in data:
        out["description"] = clean_text(data["description"]) or None
        if len(out["description"] or "") > DESCRIPTION_MAX:
            raise AppError(422, "Описание контрольной точки слишком длинное")
    return out


async def _get(session: AsyncSession, contour: str, point_id: int) -> ControlPoint:
    point = await session.get(ControlPoint, point_id)
    if point is None or point.contour != contour:
        raise AppError(404, NOT_FOUND)
    return point


async def _check_unique(
    session: AsyncSession, contour: str, key: str, point_id: int | None
) -> None:
    stmt = select(ControlPoint.id).where(
        ControlPoint.contour == contour, ControlPoint.name_key == key
    )
    if point_id is not None:
        stmt = stmt.where(ControlPoint.id != point_id)
    if (await session.execute(stmt.limit(1))).first() is not None:
        raise AppError(409, DUPLICATE)


async def _save(
    session: AsyncSession,
    contour: str,
    user: User,
    point: ControlPoint,
    action: str,
    comment: str | None,
) -> None:
    try:
        await session.flush()
        session.add(_journal(contour, user, ENTITY, str(point.id), action, comment))
        await session.commit()
    except IntegrityError:  # страховка: проверка выше идёт под блокировкой перечня контура
        await session.rollback()
        raise AppError(409, DUPLICATE) from None
    await session.refresh(point)


async def create_point(
    session: AsyncSession, contour: str, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Новая точка справочника (admin и пользователь); порядок — после последней точки
    контура. То же название (без учёта регистра и пробелов) — 409."""
    v = {"description": None, **_normalize(data)}
    await contour_lock(session, contour)
    key = name_key(v["name"])
    await _check_unique(session, contour, key, None)
    last = (
        await session.execute(
            select(func.max(ControlPoint.sort)).where(ControlPoint.contour == contour)
        )
    ).scalar_one()
    point = ControlPoint(
        contour=contour, name_key=key, sort=(last or 0) + 1, created_by=user.id, **v
    )
    session.add(point)
    await _save(session, contour, user, point, "created", None)
    log.info("control_point_created", extra={"contour": contour, "id": point.id})
    return _point_out(point, 0)


async def _uses_of(session: AsyncSession, contour: str, point_id: int) -> int:
    stmt = select(func.count()).where(
        ProcessControlPoint.contour == contour, ProcessControlPoint.control_point_id == point_id
    )
    return int((await session.execute(stmt)).scalar_one())


async def update_point(
    session: AsyncSession, contour: str, point_id: int, data: Mapping[str, Any], user: User
) -> dict[str, Any]:
    """Правка точки: переданные поля заменяются; без изменений — без записи в журнал.
    В change_log — коды изменённых полей, без значений."""
    changes = _normalize(data)
    await contour_lock(session, contour)
    point = await _get(session, contour, point_id)
    changed = [k for k in _VALUES if k in changes and changes[k] != getattr(point, k)]
    if changed:
        if "name" in changed:
            key = name_key(changes["name"])
            if key != point.name_key:
                await _check_unique(session, contour, key, point.id)
            point.name_key = key
        for k in changed:
            setattr(point, k, changes[k])
        await _save(session, contour, user, point, "updated", "поля: " + ", ".join(changed))
        log.info(
            "control_point_updated", extra={"contour": contour, "id": point.id, "fields": changed}
        )
    return _point_out(point, await _uses_of(session, contour, point.id))


async def delete_point(
    session: AsyncSession, contour: str, point_id: int, confirm: bool, user: User
) -> None:
    """Удаление точки. Есть привязки и нет confirm — 409 (detail — «Точка привязана
    к процессам: N», поле uses — N); с confirm привязки удаляются в той же транзакции,
    у каждого затронутого процесса — запись change_log, как у PUT, снявшего его точки
    (только счётчики)."""
    await contour_lock(session, contour)
    point = await _get(session, contour, point_id)
    uses = await _uses_of(session, contour, point.id)
    if uses and not confirm:
        raise AppError(409, f"Точка привязана к процессам: {uses}", extra={"uses": uses})
    gone = await session.execute(
        delete(ProcessControlPoint)
        .where(
            ProcessControlPoint.contour == contour,
            ProcessControlPoint.control_point_id == point.id,
        )
        .returning(ProcessControlPoint.process_number)
    )
    numbers = sorted(gone.scalars(), key=number_key)  # точка у процесса — не больше раза
    await session.delete(point)
    comment = f"привязок: {uses}" if uses else None
    session.add(_journal(contour, user, ENTITY, str(point_id), "deleted", comment))
    for number in numbers:
        comment = links_comment(0, 1, 0)
        session.add(_journal(contour, user, PROCESS_ENTITY, number, FIELD, comment))
    await session.commit()
    log.info("control_point_deleted", extra={"contour": contour, "id": point_id, "links": uses})


# --- точки процесса -------------------------------------------------------------------------


def links_comment(added: int, removed: int, updated: int) -> str:
    """Комментарий change_log процесса: счётчики, без названий точек."""
    text = f"контрольные точки: +{added} −{removed}"
    return f"{text}, изменено {updated}" if updated else text


async def replace_links(
    session: AsyncSession,
    contour: str,
    number: str,
    items: Sequence[Mapping[str, Any]],
    user: User,
) -> list[dict[str, Any]]:
    """Замена точек процесса (admin и пользователь): items — ProcessPointIn по порядку.
    Процесса нет в перечне или это тип (уровень 1) — 422; точки нет в контуре — 404; точка
    дважды — 422; ответственный — должность текущей оргструктуры (ключ, уже сохранённый
    у этой привязки, повторно не проверяется — как концы связей с «разрывом»), null —
    владелец процесса. В change_log — одна запись со счётчиками; без изменений — без записи."""
    await contour_lock(session, contour)
    process = await session.get(Process, (contour, number))
    if process is None:
        raise AppError(422, f"Процесс {number} не найден в перечне")
    if depth_of(number) == 1:
        raise AppError(422, "Тип процессов не может иметь контрольных точек")
    ids = [int(item["control_point_id"]) for item in items]
    if len(set(ids)) != len(ids):
        raise AppError(422, "Точка указана дважды")
    if ids:
        found = await session.execute(
            select(ControlPoint.id).where(ControlPoint.contour == contour, ControlPoint.id.in_(ids))
        )
        if set(ids) - set(found.scalars()):
            raise AppError(404, NOT_FOUND)
    existing = {
        link.control_point_id: link for link in await _contour_links(session, contour, number)
    }
    wanted: list[dict[str, Any]] = [
        {
            "responsible_key": item.get("responsible_key") or None,
            "note": clean_text(item.get("note")) or None,
            "sort": sort,
        }
        for sort, item in enumerate(items, start=1)
    ]
    new_keys = {
        k
        for point_id, v in zip(ids, wanted, strict=True)
        if (k := v["responsible_key"])
        and k != getattr(existing.get(point_id), "responsible_key", None)
    }
    positions = await merged_positions(session, contour, new_keys)
    if new_keys - positions.keys():
        raise AppError(422, NO_POSITION)
    added = updated = 0
    for point_id, v in zip(ids, wanted, strict=True):
        link = existing.pop(point_id, None)
        if link is None:
            session.add(
                ProcessControlPoint(
                    contour=contour,
                    process_number=number,
                    control_point_id=point_id,
                    created_by=user.id,
                    **v,
                )
            )
            added += 1
        elif any(getattr(link, k) != v[k] for k in _LINK_VALUES):
            for k in _LINK_VALUES:
                setattr(link, k, v[k])
            updated += 1
    for gone in existing.values():
        await session.delete(gone)
    removed = len(existing)
    if added or updated or removed:
        comment = links_comment(added, removed, updated)
        session.add(_journal(contour, user, PROCESS_ENTITY, number, FIELD, comment))
    await session.commit()
    log.info(
        "process_control_points_replaced",
        extra={
            "contour": contour,
            "number": number,
            "added": added,
            "updated": updated,
            "removed": removed,
        },
    )
    return await _links_out(session, contour, await _contour_links(session, contour, number))


# --- лист Excel «Контрольные точки» ---------------------------------------------------------

# поле -> заголовок столбца (порядок выгрузки); «Процесс — название» — справочный, при загрузке
# не читается
TITLES: dict[str, str] = {
    "process_number": "Процесс (№ БП)",
    "process_name": "Процесс — название",
    "name": "Контрольная точка",
    "kind": "Вид",
    "description": "Описание точки",
    "responsible": "Ответственная должность",
    "note": "Примечание",
}
# лист узнаётся по шапке со всеми столбцами значений
_REQUIRED = ("process_number", "name", "kind", "description", "responsible", "note")


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower()).replace("ё", "е")


_HEADS = {_head(title): fld for fld, title in TITLES.items()}
_KIND_BY_TEXT = {
    **{_head(label): code for code, label in KINDS.items()},
    **{code: code for code in KINDS},
}


def parse_kind(raw: object) -> str | None:
    """Вид точки из ячейки: «Веха» / «Контроль» / «Решение» (без учёта регистра) или код;
    пусто — None; иначе ValueError."""
    text = _head(raw)
    if not text:
        return None
    kind = _KIND_BY_TEXT.get(text)
    if kind is None:
        raise ValueError
    return kind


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
    name: str
    key: str  # name_key точки
    kind: str | None  # пусто — не указан
    description: str | None  # пусто — не указано
    responsible: str | None  # подпись должности из ячейки; пусто — владелец процесса
    note: str | None

    @property
    def natural(self) -> tuple[str, str]:
        return self.number, self.key


@dataclass
class ParsedPoints:
    rows: list[SheetRow] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)  # {row, code}


def parse_row(row: int, raw: Mapping[str, Any]) -> SheetRow | str:
    """Строка листа или код ошибки (без значений ячеек)."""
    if isinstance(raw.get("process_number"), float):  # 2.10, введённое числом, Excel хранит 2.1
        return "number_not_text"
    number = normalize_number(raw.get("process_number"))
    if not number or not is_valid_number(number):
        return "bad_number"
    if depth_of(number) == 1:
        return "type_end"
    name = clean_name(raw.get("name"))
    if not name:
        return "no_point"
    if len(name) > NAME_MAX:
        return "name_too_long"
    try:
        kind = parse_kind(raw.get("kind"))
    except ValueError:
        return "bad_kind"
    description = clean_text(raw.get("description")) or None
    if len(description or "") > DESCRIPTION_MAX:
        return "description_too_long"
    note = clean_text(raw.get("note")) or None
    if len(note or "") > NOTE_MAX:
        return "note_too_long"
    return SheetRow(
        row=row,
        number=number,
        name=name,
        key=name_key(name),
        kind=kind,
        description=description,
        responsible=clean_name(raw.get("responsible")) or None,
        note=note,
    )


def parse_points_xlsx(data: bytes) -> ParsedPoints | None:
    """Строки листа «Контрольные точки» (лист ищется по шапке, сначала — с этим названием);
    листа нет — None. Лист с этим названием без распознанной шапки — ошибка bad_header.
    Строка с ошибкой в rows не попадает: та же точка у процесса — duplicate, больше
    MAX_POINTS точек у процесса — too_many, у точки в разных строках разные указанные «Вид»
    или «Описание точки» — point_conflict. Коды — без значений ячеек."""
    found = find_sheet_rows(data, SHEET, lambda r: all(f in _columns(r) for f in _REQUIRED))
    if found is None:
        first = first_row_number(data, SHEET)
        if first is None:
            return None
        return ParsedPoints(errors=[{"row": first, "code": "bad_header"}])
    (_, header), *body = found
    cols = _columns(header)
    parsed = ParsedPoints()
    seen: set[tuple[str, str]] = set()
    count: dict[str, int] = {}
    kinds: dict[str, str] = {}
    descriptions: dict[str, str] = {}
    for row_no, row in body:
        raw = {f: row[i] if i < len(row) else None for f, i in cols.items()}
        item = parse_row(row_no, raw)
        if isinstance(item, str):
            parsed.errors.append({"row": row_no, "code": item})
            continue
        if item.natural in seen:
            code = "duplicate"
        elif count.get(item.number, 0) >= MAX_POINTS:
            code = "too_many"
        elif (item.kind and kinds.setdefault(item.key, item.kind) != item.kind) or (
            item.description
            and descriptions.setdefault(item.key, item.description) != item.description
        ):
            code = "point_conflict"
        else:
            code = None
        if code:
            parsed.errors.append({"row": row_no, "code": code})
            continue
        seen.add(item.natural)
        count[item.number] = count.get(item.number, 0) + 1
        parsed.rows.append(item)
    return parsed


def _empty_report(sheet: bool) -> dict[str, Any]:
    return {
        "sheet": sheet,
        "applied": False,
        "added": 0,
        "updated": 0,
        "unchanged": 0,
        "removed": 0,
        "breaks": 0,
        "points_created": 0,
        "points_updated": 0,
        "removed_items": [],
        "errors": [],
        "warnings": [],
    }


@dataclass
class PointPlan:
    """Разница листа «Контрольные точки» с привязками и справочником контура."""

    report: dict[str, Any]
    # (строка листа, sort в процессе, привязка или None, ключ ответственного)
    matched: list[tuple[SheetRow, int, ProcessControlPoint | None, str | None]] = field(
        default_factory=list
    )
    removed: list[ProcessControlPoint] = field(default_factory=list)
    points: dict[str, ControlPoint] = field(default_factory=dict)  # name_key -> точка контура
    created: list[ControlPoint] = field(default_factory=list)  # новые точки (ещё не в сессии)
    # точки справочника: (точка, вид, описание) по файлу — если отличаются
    changed: list[tuple[ControlPoint, str, str | None]] = field(default_factory=list)

    @property
    def removed_ids(self) -> list[int]:
        return [link.id for link in self.removed]


async def plan_import(
    session: AsyncSession, contour: str, parsed: ParsedPoints | None, numbers: set[str]
) -> PointPlan:
    """Сопоставление строк листа с привязками контура по (номер, name_key точки). numbers —
    номера перечня после загрузки: номер вне перечня — привязка сохраняется «разрывом»
    с предупреждением point_break. Новая точка без «Вида» ни в одной строке — no_kind;
    подпись должности не даёт одну должность — unknown_position. Ошибка в любой строке — план
    пуст (applied = false). Вызывать под блокировкой перечня контура."""
    if parsed is None:
        return PointPlan(_empty_report(False))
    report = _empty_report(True)
    points = {p.name_key: p for p in await _contour_points(session, contour)}
    by_id = {p.id: p for p in points.values()}
    links = await _contour_links(session, contour)
    existing = {
        (link.process_number, by_id[link.control_point_id].name_key): link for link in links
    }
    errors = list(parsed.errors)
    first: dict[str, SheetRow] = {}
    kinds: dict[str, str] = {}
    descriptions: dict[str, str] = {}
    for item in parsed.rows:
        first.setdefault(item.key, item)
        if item.kind:
            kinds.setdefault(item.key, item.kind)
        if item.description:
            descriptions.setdefault(item.key, item.description)
    errors.extend(
        {"row": item.row, "code": "no_kind"}
        for key, item in first.items()
        if key not in points and key not in kinds
    )
    ctx = RoleContext(
        index=await label_index(session, contour),
        positions=await merged_positions(
            session, contour, {k for link in links if (k := link.responsible_key)}
        ),
        bases={},
    )
    responsible: dict[int, str | None] = {}
    for item in parsed.rows:
        current = existing.get(item.natural)
        _, key, unresolved = resolve_role(
            item.responsible, (None, current.responsible_key if current else None), None, ctx
        )
        if unresolved:
            errors.append({"row": item.row, "code": "unknown_position"})
        responsible[item.row] = key
    warnings = [
        {"row": item.row, "code": "point_break", "number": item.number}
        for item in parsed.rows
        if item.number not in numbers
    ]
    report["warnings"] = warnings
    report["errors"] = sorted(errors, key=lambda e: e["row"])
    plan = PointPlan(report, points=points)
    if errors:
        return plan
    sorts: dict[str, int] = {}
    taken: set[int] = set()
    for item in parsed.rows:
        sort = sorts[item.number] = sorts.get(item.number, 0) + 1
        link = existing.get(item.natural)
        key = responsible[item.row]
        plan.matched.append((item, sort, link, key))
        if link is None:
            report["added"] += 1
            continue
        taken.add(link.id)
        if (link.responsible_key, link.note, link.sort) != (key, item.note, sort):
            report["updated"] += 1
        else:
            report["unchanged"] += 1
    for key, item in first.items():
        point = points.get(key)
        if point is None:
            plan.created.append(
                ControlPoint(
                    contour=contour,
                    name=item.name,
                    name_key=key,
                    kind=kinds[key],
                    description=descriptions.get(key),
                )
            )
            continue
        kind = kinds.get(key, point.kind)
        description = descriptions.get(key, point.description)
        if (kind, description) != (point.kind, point.description):
            plan.changed.append((point, kind, description))
    plan.removed = [link for link in links if link.id not in taken]
    report["applied"] = True
    report["removed"] = len(plan.removed)
    report["breaks"] = len(warnings)
    report["points_created"] = len(plan.created)
    report["points_updated"] = len(plan.changed)
    report["removed_items"] = [
        {"process_number": link.process_number, "control_point_id": link.control_point_id}
        for link in plan.removed
    ]
    return plan


async def apply_import(session: AsyncSession, contour: str, plan: PointPlan, user_id: Any) -> None:
    """Запись плана в транзакции загрузки (без commit): удаление привязок без строки, новые
    точки (после последней точки контура), вид и описание точек из файла, привязки."""
    if not plan.report["applied"]:
        return
    for gone in plan.removed:
        await session.delete(gone)
    await session.flush()
    last = (
        await session.execute(
            select(func.max(ControlPoint.sort)).where(ControlPoint.contour == contour)
        )
    ).scalar_one()
    points = dict(plan.points)
    for sort, point in enumerate(plan.created, start=(last or 0) + 1):
        point.sort = sort
        point.created_by = user_id
        session.add(point)
        points[point.name_key] = point
    for point, kind, description in plan.changed:
        point.kind = kind
        point.description = description
    await session.flush()
    for item, sort, link, key in plan.matched:
        if link is None:
            session.add(
                ProcessControlPoint(
                    contour=contour,
                    process_number=item.number,
                    control_point_id=points[item.key].id,
                    responsible_key=key,
                    note=item.note,
                    sort=sort,
                    created_by=user_id,
                )
            )
            continue
        for k, value in (("responsible_key", key), ("note", item.note), ("sort", sort)):
            if getattr(link, k) != value:
                setattr(link, k, value)
    await session.flush()


async def sheet_lines(
    session: AsyncSession, contour: str, names: Mapping[str, str]
) -> list[list[Any]]:
    """Строки листа «Контрольные точки» выгрузки (порядок TITLES): привязки контура
    в порядке номеров и sort. names — номер -> название процесса (справочный столбец;
    «разрыв» — пусто). Ответственный — подпись должности (как роли процесса, ADR-20)."""
    links = await _contour_links(session, contour)
    points = {p.id: p for p in await _contour_points(session, contour)}
    positions = await merged_positions(
        session, contour, {k for link in links if (k := link.responsible_key)}
    )
    lines = []
    for link in links:
        point = points[link.control_point_id]
        values = {
            "process_number": link.process_number,
            "process_name": names.get(link.process_number),
            "name": point.name,
            "kind": KINDS[point.kind],
            "description": point.description,
            "responsible": key_label(link.responsible_key, positions)
            if link.responsible_key
            else None,
            "note": link.note,
        }
        lines.append([values[k] for k in TITLES])
    return lines
