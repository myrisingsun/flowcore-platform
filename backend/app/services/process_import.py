"""Перечень бизнес-процессов: разбор листа «Бизнес-процессы», применение загрузки, чтение.

Загрузка Excel заменяет карту (спринт 33, ADR-23): применяется разница с текущим перечнем
контура (UPDATE / INSERT / DELETE), ручные правки на файл не накладываются. Столбца нет
в файле — значения поля сохраняются (kept_columns); ошибка в ячейке оставляет текущее
значение (warnings); строку пропускают только ошибки номера или названия. Роли — подписи
должностей «Должность — Блок — Департамент» (ADR-20), разбор — resolve_role. В отчёте —
номера, названия процессов и коды полей, без значений ячеек (ФИО). Повтор кода по схеме
в файле (ADR-24) — предупреждение, загрузку не блокирует, значение принимается.

Лист «Входы и выходы» (спринт 35, ADR-25) в том же файле заменяет связи контура
(services.process_flows): сначала применяются процессы, связи сверяются с получившимся
перечнем; листа нет — связи не трогаются; удаляемые связи входят в отпечаток подтверждения.
Лист заменяет и выходы процессов (спринт 43, ADR-33): удаляемые выходы — в том же отпечатке.
Лист «Контрольные точки» (спринт 38, ADR-28) — так же, после связей (services.control_points):
заменяет привязки точек к процессам, справочник точек пополняет; удаляемые привязки — в том же
отпечатке. Лист «Условия» (спринт 39, ADR-29) обрабатывается первым и только пополняет
справочник условий (services.process_conditions); столбец «Условия» листов «Бизнес-процессы»
и «Входы и выходы» задаёт условия процессов и связей (столбца нет — условия сохраняются, код
поля conditions в kept_columns); условия процессов в отпечаток подтверждения не входят.
Столбец «Этапы» (спринт 56, ADR-45) листа «Бизнес-процессы» задаёт этапы процессов так же
(код stages): нет столбца — этапы сохраняются. Лист «Роли» (спринт 57, ADR-46) заменяет роли
процессов перечня (services.process_role_sets); листа нет — роли не меняются.
"""

import asyncio
import hashlib
import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Any

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import RISK_CONTOURS
from app.core.errors import AppError
from app.core.logging import get_logger
from app.db.models import Process, ProcessImport
from app.domain.reference import clean, label_match_key
from app.services.process_codes import MAP_CODE_MAX_LENGTH, is_index
from app.services.process_roles import (
    ROLES,
    LabelIndex,
    MergedPosition,
    key_field,
    key_label,
    keys_by_fio,
    label_index,
    merged_positions,
    role_view,
)
from app.services.xlsx import XlsxError, check_upload, find_sheet_rows
from app.services.xlsx_writer import _BAD_XML

log = get_logger(__name__)

SHEET = "Бизнес-процессы"
CLARIFY_MARK = "[уточнить"
# флаг «требует уточнения» — только по владельцу и менеджеру (методолог почти везде с пометкой)
FLAG_FIELDS = ("owner", "manager")
# пометки в тексте ячеек и поля, где их показываем (порядок фиксированный)
NOTE_MARKS = (CLARIFY_MARK, "[разрыв", "[расхождение")
NOTE_FIELDS = (
    "owner",
    "manager",
    "methodologist",
    "responsible_unit",
    "business_unit",
    "it_level",
    "direction",
    "note",
    "trigger",
    "name",
)

# заголовки листа: поле -> заголовок выгрузки (services.process_export). 12 столбцов файла
# заказчика, затем срок, единица и триггер (спринт 33)
TITLES: dict[str, str] = {
    "number": "№ БП",
    "name": "Наименование бизнес-процесса",
    "kind": "Тип бизнес-процесса",
    "business_unit": "Бизнес-юнит",
    "responsible_unit": "Ответственное структурное подразделение",
    "owner": "Владелец бизнес-процесса",
    "manager": "Менеджер бизнес-процесса",
    "methodologist": "Методолог бизнес-процесса",
    "it_level": "Уровень обеспечения ИТ составляющей (коммуникации)",
    "direction": "Направление",
    "map_code": "Код по карте БП",
    "note": "Примечание",
    "duration_value": "Нормативный срок исполнения",
    "duration_unit": "Единица срока",
    "trigger": "Триггер",
}
# нормализованный заголовок (начало) -> поле; сопоставление по заголовкам, не по номерам колонок
_COLUMNS: dict[str, tuple[str, ...]] = {
    "number": ("№ бп",),
    "name": ("наименование бизнес-процесса",),
    "kind": ("тип бизнес-процесса",),
    "business_unit": ("бизнес-юнит",),
    "responsible_unit": ("ответственное структурное подразделение",),
    "owner": ("владелец бизнес-процесса",),
    "manager": ("менеджер бизнес-процесса",),
    "methodologist": ("методолог бизнес-процесса",),
    "it_level": ("уровень обеспечения ит",),
    "direction": ("направление",),
    "map_code": ("код по карте бп",),
    "note": ("примечание",),
    "duration_value": ("нормативный срок",),
    "duration_unit": ("единица срока",),
    "trigger": ("триггер",),
    "conditions": ("условия",),  # спринт 39: не поле processes (process_conditions)
    "stages": ("этапы",),  # спринт 56: не поле processes (process_stages)
}
CONDITIONS = "conditions"
STAGES = "stages"
_REQUIRED = ("number", "name")
# поля файла (кроме номера) — сверка при повторной загрузке; parent/depth выводятся из номера,
# sort — из порядка строк
FIELDS = (
    "name",
    "kind",
    "business_unit",
    "responsible_unit",
    "owner",
    "manager",
    "methodologist",
    "it_level",
    "direction",
    "map_code",
    "note",
    "duration_value",
    "duration_unit",
    "trigger",
)
# № БП: сегменты — ASCII-цифры без ведущих нулей (одиночный «0» допустим), через точку
_NUMBER_RE = re.compile(r"(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))*")
NUMBER_MAX_LENGTH = 50
# ограничения столбцов processes: длиннее — предупреждение, значение не меняется
MAX_LENGTH = {"kind": 200, "business_unit": 200, "map_code": MAP_CODE_MAX_LENGTH}

# нормативный срок: numeric(8,2), единица — код (по умолчанию календарные дни)
DEFAULT_UNIT = "days"
UNITS: dict[str, str] = {"days": "календарные дни", "workdays": "рабочие дни", "hours": "часы"}
DURATION_MAX = Decimal("999999.99")
_CENT = Decimal("0.01")
_UNIT_BY_TEXT = {
    **{text.replace("ё", "е"): code for code, text in UNITS.items()},
    **{code: code for code in UNITS},
}


def is_valid_number(number: str) -> bool:
    """Номер загрузки, создания и пути API: «1», «2.10.3»; до 50 символов."""
    return len(number) <= NUMBER_MAX_LENGTH and _NUMBER_RE.fullmatch(number) is not None


def fingerprint(numbers: Iterable[str]) -> str:
    """Отпечаток набора номеров (ветка перед удалением, удаляемые загрузкой процессы):
    16 hex-символов sha256 отсортированного списка — подтверждение того же состава."""
    text = "\n".join(sorted(set(numbers)))
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def removal_fingerprint(
    numbers: Iterable[str],
    flow_ids: Iterable[int] = (),
    point_link_ids: Iterable[int] = (),
    output_ids: Iterable[int] = (),
    role_ids: Iterable[int] = (),
) -> str | None:
    """Отпечаток удалений загрузки: номера удаляемых процессов, id удаляемых связей (ADR-25),
    привязок контрольных точек (ADR-28), выходов процессов (ADR-33) и снимаемых листом ролей
    (ADR-46); удалений нет — None. Без связей, привязок, выходов и ролей — как
    fingerprint(номера)."""
    items = [
        *numbers,
        *(f"flow:{i}" for i in flow_ids),
        *(f"control_point:{i}" for i in point_link_ids),
        *(f"output:{i}" for i in output_ids),
        *(f"role:{i}" for i in role_ids),
    ]
    return fingerprint(items) if items else None


def clean_text(value: object) -> str:
    """Текст ячейки или поля карточки — как после выгрузки и загрузки обратно: переводы строк
    — «\\n», без символов, недопустимых в XML листа (как export.write_text), неразрывные
    пробелы — обычные, trim."""
    if value is None:
        return ""
    text = str(value).replace("\r\n", "\n").replace("\r", "\n")
    return clean(_BAD_XML.sub("", text))


def parse_duration(raw: object) -> Decimal | None:
    """Нормативный срок из ячейки или запроса: число ≥ 0 (до 999 999,99), два знака после
    запятой; пусто — None. Иначе ValueError (значение в текст ошибки не попадает)."""
    if raw is None:
        return None
    if isinstance(raw, bool):
        raise ValueError
    if isinstance(raw, int | float | Decimal):
        text = str(raw)
    else:
        text = re.sub(r"\s+", "", clean(raw)).replace(",", ".")
        if not text:
            return None
    try:
        value = Decimal(text)
    except InvalidOperation:
        raise ValueError from None
    # сравнение до quantize: у огромных чисел (1e29) quantize — InvalidOperation
    if not value.is_finite() or value < 0 or value > DURATION_MAX:
        raise ValueError
    try:
        return value.quantize(_CENT, ROUND_HALF_UP)
    except ArithmeticError:
        raise ValueError from None


def parse_unit(raw: object) -> str:
    """Единица срока: «календарные дни» / «рабочие дни» / «часы» или код; пусто — дни."""
    text = clean(raw).lower().replace("ё", "е")
    if not text:
        return DEFAULT_UNIT
    unit = _UNIT_BY_TEXT.get(re.sub(r"\s+", " ", text))
    if unit is None:
        raise ValueError
    return unit


@dataclass
class ParsedProcess:
    number: str
    parent_number: str | None
    depth: int
    sort: int
    name: str
    row: int = 0  # строка листа Excel
    kind: str | None = None
    business_unit: str | None = None
    responsible_unit: str | None = None
    owner: str | None = None
    manager: str | None = None
    methodologist: str | None = None
    it_level: str | None = None
    direction: str | None = None
    map_code: str | None = None
    note: str | None = None
    duration_value: Decimal | None = None
    duration_unit: str = DEFAULT_UNIT
    trigger: str | None = None
    conditions: str | None = None  # текст столбца «Условия» (спринт 39)
    stages: object = None  # ячейка столбца «Этапы» (спринт 56)
    needs_clarification: bool = False
    # поля с ошибкой в ячейке: значение процесса не меняется (warnings)
    kept: set[str] = field(default_factory=set)


@dataclass
class ParsedProcesses:
    rows: list[ParsedProcess] = field(default_factory=list)
    errors: list[dict[str, Any]] = field(default_factory=list)
    warnings: list[dict[str, Any]] = field(default_factory=list)
    columns: set[str] = field(default_factory=set)  # поля, чьи столбцы есть в файле
    # строки с корректным номером без названия: процесс с таким номером не удаляется,
    # место в порядке — по строке файла (номер -> sort)
    unnamed: dict[str, int] = field(default_factory=dict)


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


NUMBER_NOT_TEXT = (
    "№ БП введён числом: Excel мог отбросить ноль (2.10 → 2.1). "
    "Задайте ячейке текстовый формат и введите номер заново"
)


def normalize_number(value: object) -> str:
    """«2.7.6.1.» / « 1. 2 » -> «2.7.6.1» / «1.2»; целое число ячейки 1.0 -> «1»."""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return re.sub(r"\s+", "", clean(value)).rstrip(".")


def number_key(number: str) -> tuple[int, ...]:
    """Ключ сортировки номеров «№ БП» по уровням: 2.10 после 2.9."""
    return tuple(int(x) if x.isdigit() else 0 for x in number.split("."))


def parent_of(number: str) -> str | None:
    return number.rsplit(".", 1)[0] if "." in number else None


def depth_of(number: str) -> int:
    """Уровень процесса = число сегментов номера: корни («1», «2») — уровень 1."""
    return number.count(".") + 1


def clean_name(value: object) -> str:
    """Название процесса: многострочное — в одну строку (как при загрузке файла)."""
    return re.sub(r"\s*\n+\s*", " ", clean_text(value))


def flagged(values: Mapping[str, Any]) -> bool:
    """Признак «требует уточнения»: пометка «[уточнить» у владельца или менеджера."""
    return any(CLARIFY_MARK in (values.get(f) or "").lower() for f in FLAG_FIELDS)


def needs_clarification(p: Any) -> bool:
    return flagged({f: getattr(p, f) for f in FLAG_FIELDS})


def parse_processes_xlsx(data: bytes) -> ParsedProcesses:
    rows = find_sheet_rows(data, SHEET, lambda r: all(f in _find_columns(r) for f in _REQUIRED))
    if rows is None:
        raise XlsxError(
            "В файле не найден лист с колонками «№ БП» и «Наименование бизнес-процесса»"
        )
    (_, header), *body = rows
    cols = _find_columns(header)
    parsed = ParsedProcesses(columns=set(cols) - {"number"})
    seen: set[str] = set()
    codes: dict[str, str] = {}  # код по схеме -> номер первой строки с ним (ADR-24)
    order = 0
    for row_no, row in body:

        def raw(name: str, row: tuple[Any, ...] = row) -> Any:
            i = cols.get(name)
            return row[i] if i is not None and i < len(row) else None

        def cell(name: str) -> str | None:
            return clean_text(raw(name)) or None

        typed = raw("number")
        if isinstance(typed, float) and not typed.is_integer():
            # 2.10, введённое числом, Excel хранит как 2.1 — номер в отчёт не попадает
            parsed.errors.append({"row": row_no, "number": None, "error": NUMBER_NOT_TEXT})
            continue
        number = normalize_number(typed)
        name = clean_name(raw("name"))
        if not number:
            parsed.errors.append({"row": row_no, "number": None, "error": "Нет № БП"})
            continue
        if not is_valid_number(number):  # номер в отчёт не попадает: это не номер процесса
            parsed.errors.append({"row": row_no, "number": None, "error": "Некорректный № БП"})
            continue
        if number in seen:
            parsed.errors.append({"row": row_no, "number": number, "error": "Повтор № БП"})
            continue
        seen.add(number)
        order += 1
        if not name:
            parsed.errors.append({"row": row_no, "number": number, "error": "Нет наименования"})
            parsed.unnamed[number] = order
            continue
        p = ParsedProcess(
            number=number,
            parent_number=parent_of(number),
            depth=depth_of(number),
            sort=order,
            name=name,
            row=row_no,
        )

        def warn(fld: str, error: str, p: ParsedProcess = p, row_no: int = row_no) -> None:
            p.kept.add(fld)
            parsed.warnings.append(
                {"row": row_no, "number": p.number, "field": fld, "error": error}
            )

        for fld in FIELDS:
            if fld == "name" or fld not in cols:
                continue
            if fld == "duration_value":
                try:
                    p.duration_value = parse_duration(raw(fld))
                except ValueError:
                    warn(fld, "Нормативный срок — число не меньше 0 и не больше 999 999,99")
            elif fld == "duration_unit":
                try:
                    p.duration_unit = parse_unit(raw(fld))
                except ValueError:
                    warn(fld, "Единица срока — календарные дни, рабочие дни или часы")
            else:
                value = cell(fld)
                limit = MAX_LENGTH.get(fld)
                if limit is not None and value is not None and len(value) > limit:
                    warn(fld, f"Значение длиннее {limit} символов")
                else:
                    setattr(p, fld, value)
        if CONDITIONS in cols:
            p.conditions = cell(CONDITIONS)
        p.stages = raw(STAGES)
        code = p.map_code
        if code is not None and is_index(code):  # повтор кода по схеме — значение принято
            first = codes.setdefault(code, p.number)
            if first != p.number:
                parsed.warnings.append(
                    {
                        "row": row_no,
                        "number": p.number,
                        "field": "map_code",
                        "error": f"Код по схеме повторяется: тот же код у процесса {first}"
                        " — значение принято",
                    }
                )
        p.needs_clarification = needs_clarification(p)
        parsed.rows.append(p)
    return parsed


def clarify_fields(p: Any) -> list[str]:
    """Коды полей с пометками [уточнить] / [разрыв…] / [расхождение…], порядок NOTE_FIELDS."""
    return [
        f
        for f in NOTE_FIELDS
        if (v := (getattr(p, f) or "").lower()) and any(m in v for m in NOTE_MARKS)
    ]


# --- роли: подписи должностей (ADR-23) ----------------------------------------------------


@dataclass
class RoleContext:
    """Данные разбора ячеек ролей: подписи последней оргструктуры, должности текущих ключей,
    исходные тексты файла, которые ключи заменили (old_value правки с old_key = null, если
    new_key последней правки роли совпадает с текущим ключом)."""

    index: LabelIndex
    positions: dict[str, MergedPosition]
    bases: dict[tuple[str, str], str]


def resolve_role(
    cell: str | None,
    current: tuple[str | None, str | None],
    base: str | None,
    ctx: RoleContext,
) -> tuple[str | None, str | None, bool]:
    """(текст, ключ, только текст) роли по ячейке файла. current — (текст, ключ) процесса.
    1) пусто — роль очищается; 2) подпись текущего ключа, название его должности или исходный
    текст файла, который ключ заменил, — ключ сохраняется; 3) подпись должности последней
    загрузки оргструктуры — её ключ; 4) иначе — текст без ключа (ADR-15)."""
    if not cell:
        return None, None, False
    text, key = current
    wanted = label_match_key(cell)
    if key:
        pos = ctx.positions.get(key)
        same = (key_label(key, ctx.positions), text, pos.name if pos else None, base)
        if any(s and label_match_key(s) == wanted for s in same):
            return text, key, False
    found = ctx.index.by_label.get(wanted)
    if found:
        return ctx.index.names[found], found, False
    return cell, None, True


async def _role_context(
    session: AsyncSession, contour: str, existing: Mapping[str, Process]
) -> RoleContext:
    from app.services import process_edit  # noqa: PLC0415 — цикл импорта

    keys = {k for p in existing.values() for r in ROLES if (k := getattr(p, key_field(r)))}
    edits = await process_edit.current_edits(session, contour)
    bases: dict[tuple[str, str], str] = {}
    for number, fields in edits.items():
        p = existing.get(number)
        for role in ROLES:
            if p is None or role not in fields:
                continue
            _, new_key, base = fields[role]
            if base and new_key and new_key == getattr(p, key_field(role)):
                bases[(number, role)] = base
    return RoleContext(
        index=await label_index(session, contour),
        positions=dict(await merged_positions(session, contour, keys)),
        bases=bases,
    )


# --- применение загрузки -------------------------------------------------------------------

# сравниваемые значения процесса: поля файла и ключи ролей
_SNAPSHOT = (*FIELDS, *(key_field(r) for r in ROLES))


def _snapshot(p: Any) -> dict[str, Any]:
    return {f: getattr(p, f) for f in _SNAPSHOT}


def _diff(prev: Mapping[str, Any], new: Mapping[str, Any]) -> list[str]:
    """Коды изменённых полей (роль — при смене текста или ключа)."""
    return [
        f
        for f in FIELDS
        if prev[f] != new[f] or (f in ROLES and prev[key_field(f)] != new[key_field(f)])
    ]


def _merge(
    p: ParsedProcess,
    current: Process | None,
    columns: set[str],
    ctx: RoleContext,
) -> tuple[dict[str, Any], list[str]]:
    """Значения процесса после загрузки и роли, оставшиеся текстом без ключа. Нет столбца
    или ошибка в ячейке — текущее значение (у нового процесса — пусто)."""
    values: dict[str, Any] = {"name": p.name}
    text_only: list[str] = []
    for fld in FIELDS:
        if fld == "name":
            continue
        keep = fld not in columns or fld in p.kept
        if fld in ROLES:
            kf = key_field(fld)
            now = (getattr(current, fld), getattr(current, kf)) if current else (None, None)
            if keep:
                values[fld], values[kf] = now
                continue
            base = ctx.bases.get((p.number, fld))
            text, key, only_text = resolve_role(getattr(p, fld), now, base, ctx)
            values[fld], values[kf] = text, key
            if only_text:
                text_only.append(fld)
        elif keep:
            default = DEFAULT_UNIT if fld == "duration_unit" else None
            values[fld] = getattr(current, fld) if current else default
        else:
            values[fld] = getattr(p, fld)
    if values["duration_value"] is None:  # срок не задан — единица по умолчанию
        values["duration_unit"] = DEFAULT_UNIT
    values["parent_number"] = p.parent_number
    values["depth"] = p.depth
    values["sort"] = p.sort
    return values, text_only


async def contour_lock(session: AsyncSession, contour: str) -> None:
    """Транзакционная блокировка перечня контура: загрузка файла, создание, правка и удаление
    процессов (ADR-14, ADR-23), оценки зрелости и ИТ идут по очереди."""
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtext(f"process:{contour}"))))


async def import_processes(
    session: AsyncSession,
    contour: str,
    file_name: str,
    data: bytes,
    user_id: Any,
    dry_run: bool = False,
    confirm_removed: str | None = None,
) -> dict[str, Any]:
    """Применение файла к перечню контура; ответ — как ProcessImportResult. dry_run — полный
    прогон в транзакции и откат: отчёт без записи перечня и истории загрузок (id = None).
    removed_fingerprint — отпечаток удаляемых номеров, связей, выходов, привязок точек и ролей;
    загрузка с удалениями применяется только с confirm_removed = отпечаток предпросмотра
    (состав удалений изменился — 409). Лист «Входы и выходы» (ADR-25) заменяет связи контура
    после процессов, лист «Контрольные точки» (ADR-28) — привязки точек после связей. Лист
    «Условия» (ADR-29) пополняет справочник условий до столбцов «Условия» процессов
    и связей."""
    from app.services import (  # noqa: PLC0415 — цикл импорта
        control_points,
        process_conditions,
        process_flows,
        process_role_sets,
        process_stages,
    )

    check_upload(file_name, data)
    try:
        parsed = await asyncio.to_thread(parse_processes_xlsx, data)
        parsed_flows = await asyncio.to_thread(process_flows.parse_flows_xlsx, data)
        parsed_points = await asyncio.to_thread(control_points.parse_points_xlsx, data)
        parsed_conditions = await asyncio.to_thread(process_conditions.parse_conditions_xlsx, data)
        parsed_roles = await asyncio.to_thread(process_role_sets.parse_roles_xlsx, data)
    except XlsxError:
        raise
    except Exception as exc:  # текст исключения не пишем: может содержать данные файла
        log.error("process_import_parse_failed", extra={"error_type": type(exc).__name__})
        raise XlsxError("Не удалось разобрать файл бизнес-процессов", 400) from None
    if not parsed.rows:
        raise XlsxError("В файле нет строк с № БП")

    await contour_lock(session, contour)
    existing = {
        p.number: p
        for p in (
            await session.execute(select(Process).where(Process.contour == contour))
        ).scalars()
    }
    # процессы, которых нет в файле (строка без названия процесс не удаляет)
    kept = {p.number for p in parsed.rows} | {n for n in parsed.unnamed if n in existing}
    gone = [proc for n, proc in existing.items() if n not in kept]
    # справочник условий после листа «Условия» — до столбцов «Условия» процессов и связей
    condition_plan = await process_conditions.plan_import(session, contour, parsed_conditions)
    if CONDITIONS in parsed.columns:
        await process_conditions.plan_processes(
            session, contour, condition_plan, [(p.row, p.number, p.conditions) for p in parsed.rows]
        )
    stage_plan = await process_stages.plan_import(
        session,
        contour,
        [(p.row, p.number, p.stages) for p in parsed.rows] if STAGES in parsed.columns else None,
    )
    # связи сверяются с перечнем после загрузки (kept): номер вне перечня — «разрыв»
    flow_plan = await process_flows.plan_import(
        session, contour, parsed_flows, kept, condition_plan
    )
    point_plan = await control_points.plan_import(session, contour, parsed_points, kept)
    role_plan = await process_role_sets.plan_import(session, contour, parsed_roles, kept)
    removed_fingerprint = removal_fingerprint(
        (proc.number for proc in gone),
        flow_plan.removed_ids,
        point_plan.removed_ids,
        flow_plan.removed_output_ids,
        role_plan.removed_ids,
    )
    if removed_fingerprint and not dry_run and confirm_removed != removed_fingerprint:
        raise AppError(
            409,
            "Состав удаляемых процессов, связей, выходов, контрольных точек и ролей изменился — "
            "повторите предпросмотр",
        )
    ctx = await _role_context(session, contour, existing)
    added: list[dict[str, Any]] = []
    changed: list[dict[str, Any]] = []
    text_only: list[dict[str, Any]] = []
    unchanged = 0
    for p in parsed.rows:
        current = existing.get(p.number)
        values, roles_text = _merge(p, current, parsed.columns, ctx)
        values["needs_clarification"] = flagged(values)
        if roles_text:
            text_only.append({"number": p.number, "fields": roles_text})
        if current is None:
            session.add(Process(contour=contour, number=p.number, **values))
            added.append({"number": p.number, "name": p.name})
            continue
        diff = _diff(_snapshot(current), values)
        if diff:
            changed.append({"number": p.number, "name": p.name, "fields": diff})
        else:
            unchanged += 1
        for k, v in values.items():
            if getattr(current, k) != v:
                setattr(current, k, v)
    for number, sort in parsed.unnamed.items():  # строка без названия: процесс не удаляется
        if number in existing:
            existing[number].sort = sort
    removed = []
    for proc in gone:
        removed.append({"number": proc.number, "name": proc.name})
        await session.delete(proc)
    orphans = [
        {"number": p.number, "name": p.name}
        for p in parsed.rows
        if p.parent_number is not None and p.parent_number not in kept
    ]
    value_ids = await process_conditions.apply_import(session, contour, condition_plan, user_id)
    await process_flows.apply_import(session, contour, flow_plan, user_id, value_ids)
    await control_points.apply_import(session, contour, point_plan, user_id)
    await process_conditions.apply_processes(session, contour, condition_plan, value_ids, user_id)
    await process_stages.apply_import(session, contour, stage_plan, user_id)
    await process_role_sets.apply_import(session, contour, role_plan, user_id)
    flows = flow_plan.report
    points = point_plan.report
    conditions = condition_plan.report
    kept_columns = [f for f in (*FIELDS, CONDITIONS, STAGES) if f not in parsed.columns]
    report: dict[str, Any] = {
        "new": added,
        "removed": removed,
        "changed": changed,
        "unchanged": unchanged,
        "errors": parsed.errors,
        "kept_columns": kept_columns,
        "roles_text_only": text_only,
        "warnings": parsed.warnings,
        "orphans": orphans,
        "flows": flows,
        "control_points": points,
        "conditions": conditions,
        "stages": stage_plan.report,
        "roles": role_plan.report,
    }
    imp = ProcessImport(
        contour=contour,
        file_name=file_name[:300],
        uploaded_by=user_id,
        rows_count=len(parsed.rows),
        report=report,
    )
    session.add(imp)
    await session.flush()
    if contour in RISK_CONTOURS:  # модуль рисков: разрывы связей рисков с процессами
        from app.services import risk_linking  # noqa: PLC0415 — цикл импорта

        linking = await risk_linking.after_process_import(
            session, contour, user_id, imp.id, dry_run=dry_run
        )
        report = {**report, "risk_linking": linking}
        imp.report = report
    out = {
        "id": None if dry_run else imp.id,
        "file_name": imp.file_name,
        "rows_count": imp.rows_count,
        "report": report,
        "created_at": datetime.now(UTC),
        "dry_run": dry_run,
        "removed_fingerprint": removed_fingerprint,
    }
    if dry_run:
        await session.rollback()
    else:
        await session.commit()
        out["created_at"] = imp.created_at
    log.info(
        "process_import_preview" if dry_run else "process_import",
        extra={
            "import_id": out["id"],
            "contour": contour,
            "rows": len(parsed.rows),
            "new": len(added),
            "removed": len(removed),
            "changed": len(changed),
            "errors": len(parsed.errors),
            "warnings": len(parsed.warnings),
            "orphans": len(orphans),
            "roles_text_only": len(text_only),
            "kept_columns": kept_columns,
            "flows_sheet": flows["sheet"],
            "flows_applied": flows["applied"],
            "flows_added": flows["added"],
            "flows_updated": flows["updated"],
            "flows_removed": flows["removed"],
            "flows_errors": len(flows["errors"]),
            "flows_warnings": len(flows["warnings"]),
            "points_sheet": points["sheet"],
            "points_applied": points["applied"],
            "points_added": points["added"],
            "points_updated": points["updated"],
            "points_removed": points["removed"],
            "points_created": points["points_created"],
            "points_dict_updated": points["points_updated"],
            "points_errors": len(points["errors"]),
            "points_warnings": len(points["warnings"]),
            "flows_conditions_changed": flows["conditions_changed"],
            "flows_outputs_added": flows["outputs_added"],
            "flows_outputs_renamed": flows["outputs_renamed"],
            "flows_outputs_removed": flows["outputs_removed"],
            "flows_outputs_unused": flows["outputs_unused"],
            "conditions_sheet": conditions["sheet"],
            "conditions_added": conditions["conditions_added"],
            "condition_values_added": conditions["values_added"],
            "condition_descriptions_filled": conditions["descriptions_filled"],
            "conditions_errors": len(conditions["errors"]),
            "conditions_processes_changed": conditions["processes_changed"],
            "conditions_warnings": len(conditions["warnings"]),
            "stages_processes_changed": stage_plan.report["processes_changed"],
            "stages_warnings": len(stage_plan.report["warnings"]),
            "roles_sheet": role_plan.report["sheet"],
            "roles_applied": role_plan.report["applied"],
            "roles_added": role_plan.report["added"],
            "roles_removed": role_plan.report["removed"],
            "roles_errors": len(role_plan.report["errors"]),
        },
    )
    return out


async def list_processes(
    session: AsyncSession,
    contour: str,
    kind: str | None = None,
    business_unit: str | None = None,
    q: str | None = None,
    needs_clarification: bool | None = None,
) -> list[Process]:
    stmt = select(Process).where(Process.contour == contour).order_by(Process.sort)
    if kind:
        stmt = stmt.where(Process.kind == kind)
    if business_unit:
        stmt = stmt.where(Process.business_unit == business_unit)
    if needs_clarification is not None:
        stmt = stmt.where(Process.needs_clarification.is_(needs_clarification))
    if q and q.strip():
        text = q.strip()
        like = "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        # владелец — ссылка на должность (ADR-15): ФИО из текущей оргструктуры, в тексте его нет
        owner_keys = await keys_by_fio(session, contour, like)
        stmt = stmt.where(
            or_(
                Process.number == normalize_number(text),
                Process.number.ilike(like),
                Process.map_code.ilike(like),
                Process.name.ilike(like),
                Process.owner.ilike(like),
                Process.owner_key.in_(owner_keys),
            )
        )
    return list((await session.execute(stmt)).scalars())


async def process_tree(
    session: AsyncSession,
    contour: str,
    annotate: Callable[[str], Mapping[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    """Вложенное дерево по parent_number; узел без родителя в перечне — корень.
    annotate(номер) — доп. поля узла (текущие оценки зрелости и ИТ). Роли со ссылкой на
    должность — текст из текущей оргструктуры (ADR-15)."""
    rows = await list_processes(session, contour)
    roles = await role_view(session, contour, rows)
    nodes: dict[str, dict[str, Any]] = {}
    for p in rows:
        nodes[p.number] = {
            **{c: getattr(p, c) for c in _OUT},
            **roles.fields(p),
            "clarify_fields": clarify_fields(p),
            **(annotate(p.number) if annotate else {}),
            "children": [],
        }
    roots: list[dict[str, Any]] = []
    for p in rows:
        parent = nodes.get(p.parent_number) if p.parent_number else None
        (parent["children"] if parent else roots).append(nodes[p.number])
    return roots


async def get_process(session: AsyncSession, contour: str, number: str) -> Process:
    p = await session.get(Process, (contour, normalize_number(number)))
    if p is None:
        raise AppError(404, "Бизнес-процесс не найден")
    return p


_OUT = (
    "number",
    "parent_number",
    "depth",
    "sort",
    *FIELDS,
    "needs_clarification",
)
