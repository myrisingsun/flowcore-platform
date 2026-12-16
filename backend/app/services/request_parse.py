"""Разбор заполненного запроса на расчёт численности (Прил. 2 к РБП С.3.2) в черновик формы.

Запрос не создаётся: результат — черновик с полями тела POST /requests (RequestIn) плюс
recognized / unrecognized / warnings. Разбор идёт по кодам P01…P26 в первой колонке и по подписям
реквизитов, а не по номерам строк, поэтому формы «не по шаблону» (объединённые ячейки, свои строки)
разбираются так же. Документ сводится к последовательности блоков «абзац / таблица» в порядке
следования; DOCX и PDF отличаются только чтением блоков.

ПДн: ФИО (инициатор, РП, подписанты) не извлекаются и не логируются. Из строки инициатора берётся
только текст после «Должность:», строка «Руководитель проекта (РП)» и раздел 5 не читаются,
в лог пишутся только счётчики.
"""

import io
import re
import time
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import pdfplumber
from docx import Document
from docx.oxml.ns import qn

from app.core.errors import AppError
from app.core.logging import get_logger
from app.domain.calc.types import norm_text
from app.domain.params import validate_params
from app.services.params import params_schema
from app.services.requests import issue_dict, warnings_of

log = get_logger(__name__)

Kind = Literal["docx", "pdf"]
MAX_PDF_PAGES = 20
MAX_DOCX_UNPACKED = 100 * 1024 * 1024  # защита от zip-бомбы
SCAN_DETAIL = "Скан не поддерживается, загрузите DOCX или PDF с текстом"
FORMAT_DETAIL = "Поддерживаются только файлы DOCX и PDF"
BROKEN_DETAIL = "Не удалось прочитать файл: он повреждён или не соответствует расширению"


def _error(detail: str) -> AppError:
    return AppError(422, detail, title="Файл не разобран")


# ---------- модель документа ----------


@dataclass
class Para:
    text: str


@dataclass
class Table:
    rows: list[list[str]]  # по сетке: объединённая ячейка повторяется (DOCX) или пуста (PDF)


Block = Para | Table


def _clean(text: str) -> str:
    return " ".join(text.split())


def _dedup(row: list[str]) -> list[str]:
    """Ячейки строки без повторов объединённых ячеек и пустых хвостов."""
    out: list[str] = []
    for cell in row:
        if cell.strip() and (not out or out[-1] != cell):
            out.append(cell)
    return out


# ---------- чтение DOCX ----------

_W_P, _W_R, _W_T, _W_TAB = qn("w:p"), qn("w:r"), qn("w:t"), qn("w:tab")
_W_BR, _W_CR, _W_SYM, _W_CHAR = qn("w:br"), qn("w:cr"), qn("w:sym"), qn("w:char")
# символы-флажки, вставленные через «Символ» (Wingdings) или как Unicode
_SYM_CHARS = {"F0FE": "☒", "F0FD": "☒", "F078": "☒", "F0A8": "☐", "F06F": "☐"} | {
    "2612": "☒",
    "2611": "☑",
    "2610": "☐",
}


def _p_text(p: Any) -> str:
    out: list[str] = []
    for run in p.iter(_W_R):
        for el in run:
            if el.tag == _W_T:
                out.append(el.text or "")
            elif el.tag == _W_TAB:
                out.append("\t")
            elif el.tag in (_W_BR, _W_CR):
                out.append("\n")
            elif el.tag == _W_SYM:
                out.append(_SYM_CHARS.get((el.get(_W_CHAR) or "").upper(), ""))
    return "".join(out)


def _docx_blocks(data: bytes) -> list[Block]:
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            if sum(i.file_size for i in z.infolist()) > MAX_DOCX_UNPACKED:
                raise _error(BROKEN_DETAIL)
            if "word/document.xml" not in z.namelist():
                raise _error(BROKEN_DETAIL)
        doc = Document(io.BytesIO(data))
        blocks: list[Block] = []
        for item in doc.iter_inner_content():
            if hasattr(item, "rows"):
                rows = [
                    ["\n".join(_p_text(p) for p in cell._tc.iter(_W_P)) for cell in row.cells]
                    for row in item.rows
                ]
                blocks.append(Table(rows))
            else:
                blocks.append(Para(_p_text(item._p)))
        return blocks
    except AppError:
        raise
    except Exception:  # повреждённый zip/XML: текст исключения не отдаём
        raise _error(BROKEN_DETAIL) from None


# ---------- чтение PDF ----------


def _pdf_blocks(data: bytes) -> list[Block]:
    """Таблицы (по линиям) и строки текста вне таблиц в порядке сверху вниз."""
    try:
        with pdfplumber.open(io.BytesIO(data)) as pdf:
            if len(pdf.pages) > MAX_PDF_PAGES:
                raise _error(f"В PDF больше {MAX_PDF_PAGES} страниц: это не форма запроса")
            blocks: list[Block] = []
            has_text = False
            for page in pdf.pages:
                has_text = has_text or any(c["text"].strip() for c in page.chars)
                tables = page.find_tables()
                boxes = [t.bbox for t in tables]

                def outside(obj: dict[str, Any], boxes: list[Any] = boxes) -> bool:
                    if obj.get("object_type") != "char":
                        return True
                    cx, cy = (obj["x0"] + obj["x1"]) / 2, (obj["top"] + obj["bottom"]) / 2
                    return not any(x0 <= cx <= x1 and t <= cy <= b for x0, t, x1, b in boxes)

                items: list[tuple[float, Block]] = [
                    (t.bbox[1], Table([[c or "" for c in row] for row in t.extract()]))
                    for t in tables
                ]
                items += [
                    (line["top"], Para(line["text"]))
                    for line in page.filter(outside).extract_text_lines()
                ]
                items.sort(key=lambda it: it[0])
                blocks += [b for _, b in items]
    except AppError:
        raise
    except Exception:
        raise _error(BROKEN_DETAIL) from None
    if not has_text:
        raise _error(SCAN_DETAIL)
    return blocks


def detect_kind(file_name: str, data: bytes) -> Kind:
    ext = file_name.lower().rsplit(".", 1)[-1] if "." in file_name else ""
    if ext not in ("docx", "pdf"):
        raise _error(FORMAT_DETAIL)
    magic: Kind | None = (
        "pdf" if data.startswith(b"%PDF-") else "docx" if data.startswith(b"PK\x03\x04") else None
    )
    if magic != ext:
        raise _error(BROKEN_DETAIL)
    return magic


# ---------- нормализация значений ----------

_NUMBER = re.compile(r"\d{1,3}(?:[    ]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?")
_MONTHS = {
    "янв": 1,
    "фев": 2,
    "мар": 3,
    "апр": 4,
    "мая": 5,
    "май": 5,
    "июн": 6,
    "июл": 7,
    "авг": 8,
    "сен": 9,
    "окт": 10,
    "ноя": 11,
    "дек": 12,
}
_DATE_LONG = re.compile(r"«?\s*(\d{1,2})\s*[»\"”]?\s+([а-яё]+)\s+(\d{4})", re.IGNORECASE)
_DATE_DMY = re.compile(r"(?<![\d.])(\d{1,2})\.(\d{1,2})\.(\d{4})(?![\d.])")
_DATE_ISO = re.compile(r"(?<!\d)(\d{4})-(\d{2})(?:-(\d{2}))?(?!\d)")
_DATE_MY = re.compile(r"(?<![\d.])(\d{1,2})\.(\d{4})(?![\d.])")
_DATE_ANY = re.compile(
    rf"{_DATE_DMY.pattern}|{_DATE_MY.pattern}|{_DATE_ISO.pattern}", re.IGNORECASE
)


def parse_number(text: str, unit: str | None = None) -> int | float | None:
    """«65 000» → 65000, «9 000,5» → 9000.5; допускается единица измерения в конце."""
    t = _clean(text)
    if unit and t.casefold().endswith(" " + unit.casefold()):
        t = t[: -len(unit) - 1].strip()
    if not _NUMBER.fullmatch(t):
        return None
    try:
        d = Decimal(re.sub(r"[    ]", "", t).replace(",", "."))
    except InvalidOperation:
        return None
    return int(d) if d == d.to_integral_value() else float(d)


def _safe_date(y: str, m: str, d: str | None) -> date | None:
    try:
        return date(int(y), int(m), int(d or 1))
    except ValueError:
        return None


def parse_date(text: str, *, month_only: bool = True) -> date | None:
    """Первая дата в тексте: «15» октября 2026 г., 15.10.2026, 2026-10-15, 10.2026 (1-е число)."""
    if m := _DATE_LONG.search(text):
        month = _MONTHS.get(m[2].casefold()[:3])
        if month:
            return _safe_date(m[3], str(month), m[1])
    if m := _DATE_DMY.search(text):
        return _safe_date(m[3], m[2], m[1])
    if m := _DATE_ISO.search(text):
        return _safe_date(m[1], m[2], m[3])
    if month_only and (m := _DATE_MY.search(text)):
        return _safe_date(m[2], m[1], None)
    return None


def parse_enum(text: str, allowed: list[str]) -> str | None:
    wanted = norm_text(_clean(text))
    return next((v for v in allowed if norm_text(v) == wanted), None)


def normalize_param(code: str, raw: str, spec: dict[str, Any]) -> Any:
    """Значение параметра в формате тела POST /requests; None — не распознано."""
    unit = next(p["unit"] for p in spec["object_params"] if p["code"] == code)
    if code in spec.get("enums", {}):
        return parse_enum(raw, spec["enums"][code])
    if unit == "дата":
        d = parse_date(raw)
        return d.isoformat() if d else None
    return parse_number(raw, unit)


# ---------- флажки ☒ / ☐ ----------

_BOX = "☐☒☑✔✓■□"
_CHECKED = re.compile(r"[☒☑✔✓■]\s*([^☐☒☑✔✓■□\n]+)")


def _option_lines(text: str) -> list[str]:
    """Строки вариантов: перенос текста варианта (PDF) склеивается с предыдущей строкой."""
    lines: list[str] = []
    for line in (s.strip() for s in text.split("\n")):
        if not line:
            continue
        if lines and lines[-1][:1] in _BOX and line[:1] not in _BOX and ":" not in line:
            lines[-1] += " " + line
        else:
            lines.append(line)
    return lines


def checked_options(text: str) -> list[str]:
    return [
        _clean(m[1]).rstrip(" ;,")
        for line in _option_lines(text)
        for m in _CHECKED.finditer(line)
        if _clean(m[1])
    ]


def _choice(text: str, known: tuple[str, ...] = ()) -> str | None:
    """Отмеченный вариант; без флажков в ячейке — сам текст (форма, заполненная словами)."""
    options = checked_options(text)
    if options:
        value = options[0]
    elif any(ch in text for ch in _BOX):
        return None
    else:
        value = _clean(text)
    return next((k for k in known if k.casefold() == value.casefold()), value) or None


# ---------- реквизиты по подписям ----------

_LABELS: tuple[tuple[str | None, str], ...] = (
    (None, r"регистрационный\s*№?"),
    ("request_date", r"дата запроса"),
    (None, r"кому"),
    ("initiator", r"от кого(?:\s*\(инициатор\))?|инициатор"),
    ("basis", r"основание(?: запроса)?"),
    ("object_name", r"наименование (?:проекта|объекта|очереди)(?:\s*/\s*(?:очереди|объекта))*"),
    ("object_type", r"тип(?: объекта)?"),
    (None, r"состав(?:\s*\([^)]*\))?"),
    (None, r"адрес(?:\s*/\s*местоположение)?"),
    (None, r"юридическое лицо(?:\s*\([^)]*\))?"),
    (None, r"руководитель проекта(?:\s*\(рп\))?"),
    ("current_stage", r"текущая стадия(?: на дату запроса)?"),
)
_LABEL_RES = [(f, re.compile(rf"\s*(?:{p})(?=[\s:]|$)\s*:?\s*", re.IGNORECASE)) for f, p in _LABELS]
_POSITION = re.compile(r"должность\s*:\s*(.+?)\s*[,;]?\s*(?:фио\b.*)?$", re.IGNORECASE | re.DOTALL)
_REQUISITES = re.compile(r"реквизиты[^:]*:(.*)", re.IGNORECASE | re.DOTALL)
_OBJECT_TYPES = ("Проект", "Очередь", "Отдельный объект")


def _label(text: str) -> tuple[str | None, str] | None:
    """(поле или None для непереносимой подписи, остаток текста) либо None — не подпись."""
    for name, rx in _LABEL_RES:
        if m := rx.match(text):
            return name, text[m.end() :]
    return None


def initiator_position(text: str) -> str | None:
    """Только должность («Должность: …»); ФИО и прочий текст ячейки не переносятся."""
    m = _POSITION.search(_clean(text.replace("\n", ", ")))
    value = m[1].strip(" ,;") if m else ""
    return value[:300] or None


def basis_text(text: str) -> str | None:
    parts = checked_options(_REQUISITES.sub("", text))
    if m := _REQUISITES.search(text):
        parts.append(_clean(m[1]))
    return "; ".join(p for p in parts if p) or None


# ---------- разделы ----------

_HEADING = re.compile(r"^\s*([1-5])\.\s+(\S.*)$")
_HEADING_WORDS = {3: "вех", 4: "особые условия", 5: "согласование"}
_INSTRUCTION = re.compile(r"Указываются условия.*?(?:т\.\s*п\.\)\.?|$)", re.DOTALL | re.IGNORECASE)


def _heading(text: str) -> int | None:
    m = _HEADING.match(text.strip())
    if not m or len(text) > 120:
        return None
    n = int(m[1])
    caps = m[2] == m[2].upper() and any(ch.isalpha() for ch in m[2])
    return n if caps or _HEADING_WORDS.get(n, "\0") in m[2].casefold() else None


def _sections(blocks: list[Block]) -> Iterator[tuple[int, Block]]:
    sec = 0
    for b in blocks:
        if isinstance(b, Para) and (n := _heading(b.text)) is not None:
            sec = n
            continue
        yield sec, b


# ---------- разбор ----------

_CODE = re.compile(r"[PР]\s?(\d{2})\.?")
_TEXT_PARAM = re.compile(r"^\s*[PР]\s?(\d{2})\b\s*(.*)$")
_STATUS_TAIL = re.compile(r"\s(?:Утв\.?|Оценка|ФЭМ|КСГ|Конц\.?)(?=\s|$).*$", re.IGNORECASE)


@dataclass
class Draft:
    spec: dict[str, Any]
    fields: dict[str, Any] = field(default_factory=dict)
    raw_params: dict[str, str] = field(default_factory=dict)
    unrecognized: list[dict[str, str]] = field(default_factory=list)
    milestones: list[tuple[str, str, str]] = field(default_factory=list)
    special: list[str] = field(default_factory=list)

    def miss(self, name: str, raw: str) -> None:
        self.unrecognized.append({"field": name, "raw": _clean(raw)[:300]})


def _param_code(cell: str) -> str | None:
    m = _CODE.fullmatch(cell.strip())
    return f"P{m[1]}" if m else None


def _table_params(d: Draft, table: Table, grid: tuple[int, int] | None) -> tuple[int, int] | None:
    """Строки с кодом P01…P26 в первой непустой ячейке. grid = (колонка «Значение», число колонок)
    переходит на следующую таблицу: продолжение таблицы на новой странице PDF без заголовка."""
    units = {p["code"]: norm_text(p["unit"]) for p in d.spec["object_params"]}
    for row in table.rows:
        cells = [c.strip() for c in row]
        header = [norm_text(_clean(c)) for c in cells]
        col = next((i for i, c in enumerate(header) if c.startswith("значение")), None)
        if col is not None:
            grid = (col, len(cells))
            continue
        first = next((i for i, c in enumerate(cells) if c), None)
        code = _param_code(cells[first]) if first is not None else None
        if code is None or first is None:
            continue
        rest = _dedup(cells[first + 1 :])
        if code not in units:
            d.miss(code, " ".join(rest))
            continue
        if code in d.raw_params:
            continue  # повтор строки: берётся первая
        if grid is not None and grid[1] == len(cells):
            raw = cells[grid[0]]
        else:  # без заголовка: ячейка после единицы измерения, иначе 3-я после кода
            unit_at = next((i for i, c in enumerate(rest) if norm_text(c) == units[code]), None)
            if unit_at is not None and unit_at + 1 < len(rest):
                raw = rest[unit_at + 1]
            else:
                raw = rest[2] if len(rest) > 2 else ""
        d.raw_params[code] = raw
    return grid


def _text_param(d: Draft, text: str) -> None:
    """Строка PDF без линий таблицы: «P02 Общая площадь … м² 65 000 Утв. ФЭМ»."""
    m = _TEXT_PARAM.match(text)
    if not m:
        return
    code = f"P{m[1]}"
    spec = next((p for p in d.spec["object_params"] if p["code"] == code), None)
    if spec is None:
        d.miss(code, m[2])
        return
    if code in d.raw_params:
        return
    rest = m[2]
    hits = list(re.finditer(rf"(?:^|\s){re.escape(spec['unit'])}(?=\s|$)", rest, re.IGNORECASE))
    value = rest[hits[-1].end() :] if hits else rest
    d.raw_params[code] = _STATUS_TAIL.sub("", " " + value).strip()


def _milestone_period(text: str) -> tuple[str, str] | None:
    found = [m[0] for m in _DATE_ANY.finditer(text)]
    dates = [parse_date(x) for x in found[:2]]
    if not dates or any(x is None for x in dates):
        return None
    iso = [x.isoformat() for x in dates if x]
    return iso[0], iso[1] if len(iso) > 1 else ""


def _table_milestones(d: Draft, table: Table, cols: tuple[int, int, int] | None) -> Any:
    for row in table.rows:
        cells = [_clean(c) for c in row]
        head = [norm_text(c) for c in cells]
        if head and head[0].startswith("веха"):
            date_col = next((i for i, c in enumerate(head) if "дата" in c), 1)
            note_col = next((i for i, c in enumerate(head) if "примечан" in c), 2)
            cols = (0, date_col, note_col)
            continue
        if cols is None:
            return None
        name, period, note = (cells[i] if i < len(cells) else "" for i in cols)
        if not any((name, period, note)):
            continue
        d.milestones.append((name, period, note if note not in (name, period) else ""))
    return cols


_TEXT_MILESTONE = re.compile(
    rf"^(?P<name>.+?)\s+(?P<period>(?:{_DATE_ANY.pattern})(?:\s*[–—-]\s*(?:{_DATE_ANY.pattern}))?)"
    r"(?:\s+(?P<note>.*))?$",
    re.IGNORECASE,
)


def _is_milestone_table(table: Table) -> bool:
    return any(r and norm_text(r[0]).startswith("веха") for r in table.rows)


def _collect(d: Draft, blocks: list[Block]) -> None:
    grid: tuple[int, int] | None = None
    ms_cols: tuple[int, int, int] | None = None
    label: str | None = None  # поле подписи, текст которой продолжается строками PDF
    label_text: dict[str, list[str]] = {}
    special_paras: list[str] = []
    for sec, b in _sections(blocks):
        if sec >= 5:  # согласование и подписи (ФИО) не читаются
            break
        if sec == 4:
            ms_cols = None
        if isinstance(b, Table):
            label = None
            grid = _table_params(d, b, grid)
            if ms_cols is not None or _is_milestone_table(b):
                ms_cols = _table_milestones(d, b, ms_cols)
            if sec == 4:
                d.special += [c for row in b.rows for c in _dedup(row)]
            elif sec <= 1:
                for row in b.rows:
                    cells = _dedup(row)
                    if len(cells) < 2 or len(cells[0]) > 80:
                        continue
                    hit = _label(cells[0])
                    if hit and hit[0] and hit[0] not in label_text:
                        label_text[hit[0]] = ["\n".join(cells[1:])]
            continue
        text = b.text.strip()
        if not text:
            continue
        if sec == 4:
            special_paras.append(b.text)
            continue
        if sec == 3:
            if ms_cols is None and (m := _TEXT_MILESTONE.match(_clean(text))):
                d.milestones.append((m["name"], m["period"], m["note"] or ""))
            continue
        _text_param(d, text)
        if sec <= 1:
            if hit := _label(text):
                label = hit[0] if hit[0] and hit[0] not in label_text else None
                if label:
                    label_text[label] = [hit[1]]
            elif label:
                label_text[label].append(text)
    if not d.special and special_paras:
        text = _INSTRUCTION.sub("", "\n".join(special_paras))
        d.special = [p for p in (s.strip() for s in text.split("\n")) if p]
    for name, parts in label_text.items():
        d.fields[name] = "\n".join(parts)


def _milestones_out(d: Draft) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for name, period, note in d.milestones:
        n = str(len(out) + 1)
        span = _milestone_period(period)
        if span is None:
            d.miss(f"milestones.{n}", period)
        start, end = span or ("", "")
        out[n] = {"name": name or f"Веха {n}", "start": start, "end": end, "phase": note}
    return out


def build_draft(blocks: list[Block], spec: dict[str, Any], soft_wraps: bool) -> dict[str, Any]:
    d = Draft(spec)
    _collect(d, blocks)
    raw = d.fields
    recognized: list[str] = []

    request_date = parse_date(raw.get("request_date", ""), month_only=False)
    initiator = initiator_position(raw.get("initiator", ""))
    basis = basis_text(raw["basis"]) if "basis" in raw else None
    object_name = _clean(raw.get("object_name", ""))[:300] or None
    object_type = _choice(raw["object_type"], _OBJECT_TYPES) if "object_type" in raw else None
    stage = _choice(raw["current_stage"]) if "current_stage" in raw else None
    for name, value in (
        ("request_date", request_date),
        ("initiator", initiator),
        ("basis", basis),
        ("object_name", object_name),
        ("object_type", object_type),
    ):
        if value:
            recognized.append(name)
        elif name == "initiator":
            d.miss(name, "")  # текст ячейки не возвращается: в нём может быть ФИО
        elif name in raw or name in ("request_date", "object_name"):
            d.miss(name, raw.get(name, ""))

    params: dict[str, Any] = {}
    for p in spec["object_params"]:
        code = p["code"]
        raw_value = d.raw_params.get(code, "")
        value = normalize_param(code, raw_value, spec) if _clean(raw_value) else None
        if value is None:
            d.miss(code, raw_value)
        else:
            params[code] = value
    for issue in validate_params(params, spec):  # отрицательные и прочие недопустимые
        code = issue.fields[0]
        d.miss(code, d.raw_params.get(code, ""))
        params.pop(code, None)
    recognized += list(params)

    milestones = _milestones_out(d)
    if milestones:
        recognized.append("milestones")
    joiner = " " if soft_wraps else "\n"
    special = joiner.join(d.special)
    special = (_clean(special) if soft_wraps else special.strip()) or None
    if special:
        recognized.append("special_conditions")

    warnings = [issue_dict(w) for w in warnings_of(params)]
    if initiator is None:
        warnings.append(
            {
                "code": "initiator_position",
                "fields": ["initiator"],
                "message": "Укажите должность инициатора: ФИО из формы не переносится",
            }
        )
    return {
        "request_date": request_date,
        "initiator": initiator,
        "basis": basis,
        "object_name": object_name,
        "object_type": object_type,
        "params": params,
        "phases": None,  # в форме Прил. 2 фаз F1…F5 нет — задаются в форме сервиса
        "milestones": milestones,
        "special_conditions": special,
        "current_stage": stage,
        "recognized": recognized,
        "unrecognized": d.unrecognized,
        "warnings": warnings,
    }


def parse_request_file(file_name: str, data: bytes) -> dict[str, Any]:
    """Черновик запроса из DOCX/PDF. Синхронно (CPU): вызывать через asyncio.to_thread."""
    started = time.perf_counter()
    kind = detect_kind(file_name, data)
    blocks = _docx_blocks(data) if kind == "docx" else _pdf_blocks(data)
    draft = build_draft(blocks, params_schema(), soft_wraps=kind == "pdf")
    log.info(
        "request_parsed",
        extra={
            "kind": kind,
            "size": len(data),
            "params_recognized": sum(1 for c in draft["recognized"] if c.startswith("P")),
            "milestones": len(draft["milestones"]),
            "unrecognized": len(draft["unrecognized"]),
            "duration_ms": round((time.perf_counter() - started) * 1000),
        },
    )
    return draft
