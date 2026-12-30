"""Шаблон и загрузка справочников процессов из Excel (спринт 46, ADR-35).

Четыре справочника — «Документы и информация» (artifacts), «Внешние стороны» (parties),
«Контрольные точки» (points), «Условия» (conditions) — загружаются одним конвейером: разбор
строк листа -> ошибки -> план по name_key -> запись под блокировкой перечня контура одной
транзакцией. Для каждого справочника свои разбор строки и запись.

Пятый вид — «Этапы и гейты» (stages, спринт 56, ADR-45): три листа, разбор и запись —
services.stage_import; у его ошибок указан лист, счётчики даны и по листам.

Правила (одни для всех справочников):
- пустая ячейка и отсутствующий столбец — поле записи не меняется; непустое значение
  перезаписывает поле (описание условия — тоже);
- строки одной записи (по name_key) с разными непустыми значениями поля — ошибка conflict
  в каждой такой строке; одинаковые строки — одна запись;
- ошибка хотя бы в одной строке — ничего не записывается;
- ничего не удаляется и не переименовывается.

Запись — единица счётчиков: у условий — условие (строки на его значения), у остальных —
название. Новые записи документов и сторон создаёт process_dictionaries.add_entries (предел
MAX_ENTRIES и журнал — общие).

Названия и описания — свободные тексты (могут содержать ФИО): в логи, change_log, тексты
ошибок и отчёт попадают только номера строк, коды ошибок, id и счётчики."""

import asyncio
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Literal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import (
    ChangeLog,
    ControlPoint,
    ExternalParty,
    ProcessArtifact,
    ProcessCondition,
    User,
)
from app.domain.reference import clean
from app.services import (
    control_points,
    process_conditions,
    process_dictionaries,
)
from app.services.export import _new_workbook, _table, _workbook_bytes, text_column
from app.services.process_import import clean_name, clean_text, contour_lock
from app.services.requests import MSK
from app.services.template_help import add_help_sheet
from app.services.xlsx import check_upload, find_sheet_rows

log = get_logger(__name__)

DictionaryKind = Literal["artifacts", "parties", "points", "conditions", "stages"]

# коды ошибок строк
EMPTY_NAME = "empty_name"
NAME_TOO_LONG = "name_too_long"
BAD_KIND = "bad_kind"
DESCRIPTION_TOO_LONG = "description_too_long"
SEPARATORS = "separators"
CONFLICT = "conflict"
LIMIT = "limit"

HAS_ERRORS = "В файле есть ошибки"


@dataclass(frozen=True)
class Spec:
    sheet: str
    titles: dict[str, str]  # поле -> заголовок столбца; первое — название записи
    kinds: Mapping[str, str] = field(default_factory=dict)  # код -> подпись вида (нет — пусто)
    more: tuple["Spec", ...] = ()  # остальные листы книги (этапы и гейты)
    file: str = ""  # имя файла шаблона; пусто — название листа


SPECS: dict[str, Spec] = {
    "artifacts": Spec(
        "Документы и информация",
        {"name": "Название", "kind": "Вид", "description": "Описание"},
        process_dictionaries.ARTIFACT_KINDS,
    ),
    "parties": Spec("Внешние стороны", {"name": "Название", "description": "Описание"}),
    "points": Spec(
        control_points.SHEET,
        {"name": "Контрольная точка", "kind": "Вид", "description": "Описание точки"},
        control_points.KINDS,
    ),
    "conditions": Spec(process_conditions.SHEET, process_conditions.TITLES),
    "stages": Spec(
        "Этапы",
        {"number": "№", "name": "Этап", "description": "Описание"},
        more=(
            Spec(
                "Гейты",
                {
                    "code": "Код гейта",
                    "name": "Гейт",
                    "decided_by": "Кто принимает решение",
                    "stage": "Этап",
                },
            ),
            Spec(
                "Артефакты гейтов",
                {
                    "gate": "Код гейта",
                    "name": "Документ или информация",
                    "source_number": "Процесс-источник (№ БП)",
                    "conditions": process_conditions.COLUMN,
                },
            ),
        ),
        file="Этапы и гейты",
    ),
}


def _head(cell: object) -> str:
    return re.sub(r"\s+", " ", clean(cell).lower()).replace("ё", "е")


@dataclass
class Row:
    """Разобранная строка листа: название записи, его name_key и непустые значения полей
    (kind — код, description); у условий value — название значения."""

    row: int
    name: str
    key: str
    fields: dict[str, Any] = field(default_factory=dict)
    value: str | None = None


@dataclass
class Entry:
    """Запись файла: первое написание названия, значения полей по строкам, значения условия."""

    name: str
    rows: list[Row] = field(default_factory=list)
    fields: dict[str, Any] = field(default_factory=dict)


Plan = dict[str, Entry]  # name_key -> запись файла по порядку появления


def _no_sheet(spec: Spec) -> AppError:
    return AppError(422, f"В файле нет листа «{spec.sheet}» с нужными столбцами")


# --- разбор строк ---------------------------------------------------------------------------


def _titles_index(spec: Spec) -> dict[str, str]:
    return {_head(title): fld for fld, title in spec.titles.items()}


def _columns(spec: Spec, row: tuple[Any, ...]) -> dict[str, int]:
    index = _titles_index(spec)
    found: dict[str, int] = {}
    for i, cell in enumerate(row):
        fld = index.get(_head(cell))
        if fld is not None:
            found.setdefault(fld, i)
    return found


def _kind_cell(spec: Spec, raw: object) -> str | None:
    """Вид из ячейки: подпись (без учёта регистра) или код; пусто — None; неизвестное — текст
    как есть (его отклонит проверка значений записи)."""
    text = _head(raw)
    if not text:
        return None
    labels = {_head(label): code for code, label in spec.kinds.items()}
    return labels.get(text) or (text if text in spec.kinds else clean_text(raw))


def _artifact_row(model: type[Any], spec: Spec, row_no: int, raw: dict[str, Any]) -> Row | str:
    """Строка документа или стороны: значения проверяет process_dictionaries._values (те же
    правила, что у API); его ошибка — код строки."""
    data: dict[str, Any] = {"name": raw.get("name")}
    if (kind := _kind_cell(spec, raw.get("kind"))) is not None:
        data["kind"] = kind
    if clean_text(raw.get("description")):
        data["description"] = raw["description"]
    try:
        values = process_dictionaries._values(model, data)
    except AppError as exc:
        return {
            process_dictionaries.EMPTY: EMPTY_NAME,
            process_dictionaries.NAME_TOO_LONG: NAME_TOO_LONG,
            process_dictionaries.BAD_KIND: BAD_KIND,
            process_dictionaries.DESCRIPTION_TOO_LONG: DESCRIPTION_TOO_LONG,
        }[exc.detail]
    name = values.pop("name")
    return Row(row_no, name, process_dictionaries.name_key(name), values)


def _point_row(spec: Spec, row_no: int, raw: dict[str, Any]) -> Row | str:
    name = clean_name(raw.get("name"))
    if not name:
        return EMPTY_NAME
    if len(name) > control_points.NAME_MAX:
        return NAME_TOO_LONG
    fields: dict[str, Any] = {}
    try:
        if (kind := control_points.parse_kind(raw.get("kind"))) is not None:
            fields["kind"] = kind
    except ValueError:
        return BAD_KIND
    if description := clean_text(raw.get("description")):
        if len(description) > control_points.DESCRIPTION_MAX:
            return DESCRIPTION_TOO_LONG
        fields["description"] = description
    return Row(row_no, name, control_points.name_key(name), fields)


def _parse_flat(kind: str, data: bytes) -> tuple[list[Row], list[dict[str, Any]]]:
    """Строки листа документов, сторон или точек: шапка — столбец названия (остальные
    столбцы необязательны). Нет шапки — 422."""
    spec = SPECS[kind]
    found = find_sheet_rows(
        data, spec.sheet, lambda r: "name" in _columns(spec, r), only=True
    )  # лист чужого справочника с такой же шапкой «Название» не принимается
    if found is None:
        raise _no_sheet(spec)
    (_, header), *body = found
    cols = _columns(spec, header)
    rows: list[Row] = []
    errors: list[dict[str, Any]] = []
    for row_no, cells in body:
        raw = {f: cells[i] if i < len(cells) else None for f, i in cols.items()}
        if kind == "points":
            item = _point_row(spec, row_no, raw)
        else:
            model = ProcessArtifact if kind == "artifacts" else ExternalParty
            item = _artifact_row(model, spec, row_no, raw)
        if isinstance(item, str):
            errors.append({"row": row_no, "code": item})
        else:
            rows.append(item)
    return rows, errors


_CONDITION_CODES = {
    "no_condition": EMPTY_NAME,
    "no_value": EMPTY_NAME,
    "bad_name": SEPARATORS,
    "name_too_long": NAME_TOO_LONG,
    "description_too_long": DESCRIPTION_TOO_LONG,
}


def _parse_conditions(data: bytes) -> tuple[list[Row], list[dict[str, Any]]]:
    """Строки листа «Условия» — разбор книги процессов (process_conditions)."""
    parsed = process_conditions.parse_conditions_xlsx(data)
    if parsed is None or any(e["code"] == "bad_header" for e in parsed.errors):
        raise _no_sheet(SPECS["conditions"])
    rows = [
        Row(
            r.row,
            r.condition,
            process_conditions.name_key(r.condition),
            {"description": r.description} if r.description else {},
            r.value,
        )
        for r in parsed.rows
    ]
    errors = [{"row": e["row"], "code": _CONDITION_CODES[e["code"]]} for e in parsed.errors]
    return rows, errors


# --- план -----------------------------------------------------------------------------------


def _merge_rows(rows: list[Row]) -> tuple[Plan, list[dict[str, Any]]]:
    """Строки по name_key записи; поле с разными значениями — conflict во всех строках,
    где оно указано."""
    plan: Plan = {}
    for row in rows:
        entry = plan.setdefault(row.key, Entry(row.name))
        entry.rows.append(row)
    errors: list[dict[str, Any]] = []
    for entry in plan.values():
        for fld in {f for r in entry.rows for f in r.fields}:
            values = {r.fields[fld] for r in entry.rows if fld in r.fields}
            if len(values) == 1:
                entry.fields[fld] = next(iter(values))
            else:
                errors += [{"row": r.row, "code": CONFLICT} for r in entry.rows if fld in r.fields]
    return plan, errors


@dataclass
class Diff:
    """Разница файла с записями контура: ключи новых, изменённых и без изменений записей."""

    created: list[str] = field(default_factory=list)
    updated: list[str] = field(default_factory=list)
    unchanged: list[str] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)


def _changed(current: Mapping[str, Any], fields: Mapping[str, Any]) -> bool:
    return any(current.get(f) != v for f, v in fields.items())


def _classify(
    entries: Plan,
    current: Mapping[str, Mapping[str, Any]],
    capacity: int,
    kind_required: bool,
) -> Diff:
    """Новые (в пределах capacity — иначе limit в первой строке записи), изменённые и
    неизменённые записи; у новой точки без вида — bad_kind. Только записи без ошибок строк."""
    out = Diff()
    for key, entry in entries.items():
        if key in current:
            (out.updated if _changed(current[key], entry.fields) else out.unchanged).append(key)
        elif len(out.created) >= capacity:
            out.errors.append({"row": entry.rows[0].row, "code": LIMIT})
        elif kind_required and "kind" not in entry.fields:
            out.errors += [{"row": r.row, "code": BAD_KIND} for r in entry.rows]
        else:
            out.created.append(key)
    return out


def _entry_state(entry: Any, fields: tuple[str, ...]) -> dict[str, Any]:
    return {f: getattr(entry, f) for f in fields}


def _log(contour: str, user: User, entity: str, entry_id: int, fld: str) -> ChangeLog:
    """Журнал записи: id и действие, без значений."""
    return ChangeLog(
        contour=contour,
        user_id=user.id,
        entity=entity,
        entity_key=str(entry_id),
        field=fld,
        old_value=None,
        new_value=None,
        comment=None,
    )


# --- применение по справочникам -------------------------------------------------------------


_REPORT = ("created", "updated", "unchanged")


async def _artifacts_like(
    session: AsyncSession,
    contour: str,
    model: type[Any],
    entries: Plan,
    user: User,
    dry_run: bool,
) -> Diff:
    """Документы и стороны: новые записи — process_dictionaries.add_entries (предел и журнал
    общие), у существующих — переданные поля (журнал updated)."""
    current = await process_dictionaries.by_key(session, model, contour)
    fields = ("kind", "description") if model is ProcessArtifact else ("description",)
    state = {k: _entry_state(e, fields) for k, e in current.items()}
    plan = _classify(entries, state, process_dictionaries.MAX_ENTRIES - len(current), False)
    if plan.errors or dry_run:
        return plan
    created = await process_dictionaries.add_entries(
        session, model, contour, (entries[k].name for k in plan.created), user.id
    )
    for key, entry in zip(plan.created, created, strict=True):
        for fld, value in entries[key].fields.items():
            setattr(entry, fld, value)
    for key in plan.updated:
        for fld, value in entries[key].fields.items():
            setattr(current[key], fld, value)
        session.add(
            _log(
                contour,
                user,
                model.__tablename__,
                current[key].id,
                process_dictionaries.UPDATED,
            )
        )
    return plan


async def _points(
    session: AsyncSession, contour: str, entries: Plan, user: User, dry_run: bool
) -> Diff:
    """Контрольные точки: новая точка — после последней точки контура, вид обязателен."""
    rows = await session.execute(select(ControlPoint).where(ControlPoint.contour == contour))
    current = {p.name_key: p for p in rows.scalars()}
    state = {k: _entry_state(p, ("kind", "description")) for k, p in current.items()}
    plan = _classify(entries, state, process_dictionaries.MAX_ENTRIES - len(current), True)
    if plan.errors or dry_run:
        return plan
    last = (
        await session.execute(
            select(func.max(ControlPoint.sort)).where(ControlPoint.contour == contour)
        )
    ).scalar_one()
    created = [
        ControlPoint(
            contour=contour,
            name=entries[key].name,
            name_key=key,
            sort=sort,
            created_by=user.id,
            **{"description": None, **entries[key].fields},
        )
        for sort, key in enumerate(plan.created, start=(last or 0) + 1)
    ]
    session.add_all(created)
    for key in plan.updated:
        for fld, value in entries[key].fields.items():
            setattr(current[key], fld, value)
    await session.flush()
    for point in created:
        session.add(_log(contour, user, control_points.ENTITY, point.id, "created"))
    for key in plan.updated:
        session.add(_log(contour, user, control_points.ENTITY, current[key].id, "updated"))
    return plan


async def _conditions(
    session: AsyncSession, contour: str, entries: Plan, user: User, dry_run: bool
) -> Diff:
    """Условия: недостающие условия и значения добавляет process_conditions.apply_import
    (порядок и пределы — как у книги процессов; предел — limit), описание условия из файла
    перезаписывает прежнее."""
    rows = [
        process_conditions.SheetRow(r.row, e.name, r.value or "", r.fields.get("description"))
        for e in entries.values()
        for r in e.rows
    ]
    book = await process_conditions.plan_import(
        session, contour, process_conditions.ParsedConditions(rows=rows)
    )
    out = Diff(errors=[{"row": e["row"], "code": LIMIT} for e in book.report["errors"]])
    over = {e["row"] for e in out.errors}  # строки сверх предела: запись не учитывается
    current = {c.name_key: c for c in book.current.conditions}
    book.filled = []
    for key, entry in entries.items():
        if any(r.row in over for r in entry.rows):
            continue
        description = entry.fields.get("description")
        if key in book.new_conditions:
            if description:
                book.new_conditions[key] = (book.new_conditions[key][0], description)
            out.created.append(key)
            continue
        changed = bool(description) and current[key].description != description
        if changed:
            book.filled.append((current[key], str(description)))
        grown = any(pair[0] == key for pair, _ in book.new_values)
        (out.updated if changed or grown else out.unchanged).append(key)
    if out.errors or dry_run:
        return out
    await process_conditions.apply_import(session, contour, book, user.id)
    known = {*out.created, *out.updated}
    saved = await session.execute(
        select(ProcessCondition.id, ProcessCondition.name_key).where(
            ProcessCondition.contour == contour, ProcessCondition.name_key.in_(known)
        )
    )
    for condition_id, key in saved.all():
        action = "created" if key in out.created else "updated"
        session.add(_log(contour, user, process_conditions.CONDITION_ENTITY, condition_id, action))
    return out


async def import_dictionary(
    session: AsyncSession,
    contour: str,
    kind: DictionaryKind,
    file_name: str,
    data: bytes,
    user: User,
    dry_run: bool,
) -> dict[str, Any]:
    """Загрузка справочника из .xlsx: dry_run — сводка без записи, иначе запись одной
    транзакцией под блокировкой перечня контура. Нет листа с шапкой справочника — 422;
    ошибки строк при записи — 422 (ничего не записано), при dry_run — в ответе."""
    check_upload(file_name, data)
    if kind == "stages":
        return await _import_stages(session, contour, data, user, dry_run)
    if kind == "conditions":
        rows, errors = await asyncio.to_thread(_parse_conditions, data)
    else:
        rows, errors = await asyncio.to_thread(_parse_flat, kind, data)
    entries, conflicts = _merge_rows(rows)
    errors += conflicts
    bad = {e["row"] for e in conflicts}
    entries = {
        k: e for k, e in entries.items() if not any(r.row in bad for r in e.rows)
    }  # записи с конфликтом дальше не планируются
    if not dry_run:
        await contour_lock(session, contour)
    if kind == "conditions":
        plan = await _conditions(session, contour, entries, user, dry_run or bool(errors))
    elif kind == "points":
        plan = await _points(session, contour, entries, user, dry_run or bool(errors))
    else:
        model = ProcessArtifact if kind == "artifacts" else ExternalParty
        plan = await _artifacts_like(
            session, contour, model, entries, user, dry_run or bool(errors)
        )
    found = sorted({(e["row"], e["code"]) for e in [*errors, *plan.errors]})
    report = {
        "kind": kind,
        "created": len(plan.created),
        "updated": len(plan.updated),
        "unchanged": len(plan.unchanged),
        "errors": [{"row": row, "code": code} for row, code in found],
    }
    return await _finish(session, contour, user, report, dry_run)


async def _import_stages(
    session: AsyncSession, contour: str, data: bytes, user: User, dry_run: bool
) -> dict[str, Any]:
    """Этапы, гейты и артефакты гейтов (services.stage_import)."""
    from app.services import stage_import  # noqa: PLC0415 — цикл импорта

    parsed = await asyncio.to_thread(stage_import.parse, data)
    if not dry_run:
        await contour_lock(session, contour)
    plan = await stage_import.run(session, contour, parsed, user, dry_run)
    order = {sheet: i for i, sheet in enumerate(plan.entries)}
    found = sorted({(order[e["sheet"]], e["row"], e["code"], e["sheet"]) for e in plan.errors})
    sheets = [
        {"sheet": sheet, **{k: len(getattr(plan, k)[sheet]) for k in _REPORT}} for sheet in order
    ]
    report = {
        "kind": "stages",
        **{k: sum(s[k] for s in sheets) for k in _REPORT},
        "errors": [{"sheet": sheet, "row": row, "code": code} for _, row, code, sheet in found],
        "sheets": sheets,
    }
    return await _finish(session, contour, user, report, dry_run)


async def _finish(
    session: AsyncSession, contour: str, user: User, report: dict[str, Any], dry_run: bool
) -> dict[str, Any]:
    """Конец загрузки: ошибки при записи — откат и 422, иначе commit; лог — счётчики."""
    if report["errors"] and not dry_run:
        await session.rollback()
        raise AppError(422, HAS_ERRORS, extra={"errors": report["errors"]})
    if not dry_run:
        await session.commit()
    log.info(
        "dictionary_imported" if not dry_run else "dictionary_import_previewed",
        extra={
            "contour": contour,
            "user_id": str(user.id),
            "kind": report["kind"],
            **{f"{k}_count": report[k] for k in _REPORT},  # created — поле LogRecord
            "errors": len(report["errors"]),
        },
    )
    return report


# --- шаблон ---------------------------------------------------------------------------------


async def _template_lines(session: AsyncSession, contour: str, kind: str) -> list[list[Any]]:
    spec = SPECS[kind]
    if kind == "conditions":
        return await process_conditions.sheet_lines(session, contour)
    if kind == "parties":
        return [
            [e["name"], e["description"]]
            for e in await process_dictionaries.list_parties(session, contour)
        ]
    entries = (
        await process_dictionaries.list_artifacts(session, contour)
        if kind == "artifacts"
        else await control_points.list_points(session, contour)
    )
    return [[e["name"], spec.kinds.get(e["kind"] or ""), e["description"]] for e in entries]


def _build(
    kind: DictionaryKind, lines: list[list[Any]], more: Sequence[list[list[Any]]] = ()
) -> bytes:
    """Книга шаблона (openpyxl, CPU) — из asyncio.to_thread; more — строки листов spec.more."""
    spec = SPECS[kind]
    wb, ws = _new_workbook(spec.sheet)
    _table(ws, [(title, None) for title in spec.titles.values()], lines)
    for i, sheet in enumerate(spec.more):
        rows = more[i] if more else []
        ws = wb.create_sheet(sheet.sheet)
        _table(ws, [(title, None) for title in sheet.titles.values()], rows)
        for at, fld in enumerate(sheet.titles, start=1):
            if fld in ("code", "gate", "source_number"):  # 2.10, а не 2.1; 1-2, а не дата
                text_column(ws, at, len(rows))
    add_help_sheet(wb, kind)
    return _workbook_bytes(wb)


async def template_xlsx(
    session: AsyncSession, contour: str, kind: DictionaryKind, user: User | None = None
) -> tuple[bytes, str]:
    """(.xlsx, имя файла): шапка справочника, его текущие записи (у условий — строка на
    значение) и лист «Как заполнять». Файл загружается обратно без изменений."""
    spec = SPECS[kind]
    more: list[list[list[Any]]] = []
    if kind == "stages":
        from app.services import stage_import  # noqa: PLC0415 — цикл импорта

        lines, *more = await stage_import.template_lines(session, contour)
    else:
        lines = await _template_lines(session, contour, kind)
    data = await asyncio.to_thread(_build, kind, lines, more)
    log.info(
        "dictionary_template",
        extra={
            "contour": contour,
            "user_id": str(user.id) if user else None,
            "kind": kind,
            "rows": len(lines) + sum(len(rows) for rows in more),
        },
    )
    return data, f"{spec.file or spec.sheet} {datetime.now(MSK).date().isoformat()}.xlsx"
