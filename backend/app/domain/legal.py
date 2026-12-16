"""Файл связки «управленческая — юридическая должность» (спринт 29): чистый разбор строк листа.

Строка файла — юридическая должность (юрлицо + подразделение + название + ставки) и
необязательная ссылка на управленческую должность оргструктуры: скрытый «Ключ» и понятные
столбцы «Департамент / Блок / Управленческая должность». Столбцы — по заголовкам, не по
номерам. ФИО в файле нет (столбец ФИО, если есть, не читается)."""

import re
import unicodedata
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from app.core.errors import AppError
from app.domain.reference import clean

HEADER_PROBE = 10  # заголовок ищется в первых строках листа
TEXT_MAX = 300  # legal_positions.legal_entity / subdivision / name
RATE_MAX = Decimal("99999.99")  # Numeric(7, 2)
_CENT = Decimal("0.01")
FILENAME_MAX = 120  # имя файла в архиве вместе с расширением и суффиксом _N
COMPONENT_MAX = 100  # каталог архива (юрлицо, подразделение): 100 символов — до 200 байт UTF-8
_FORBIDDEN_CHARS = frozenset('\\/:*?"<>|«»')

# поле -> нормализованные заголовки; порядок — порядок столбцов шаблона
LINK_COLUMNS: dict[str, tuple[str, ...]] = {
    "key": ("ключ",),
    "department": ("департамент",),
    "block": ("блок / направление", "блок"),
    "management": ("управленческая должность",),
    "legal_entity": ("юридическое лицо",),
    "subdivision": ("подразделение (юр.)",),
    "name": ("должность (юр.)",),
    "rate": ("количество ставок",),
}
# заголовки шаблона и сообщений
LINK_TITLES: dict[str, str] = {
    "key": "Ключ",
    "department": "Департамент",
    "block": "Блок / направление",
    "management": "Управленческая должность",
    "legal_entity": "Юридическое лицо",
    "subdivision": "Подразделение (юр.)",
    "name": "Должность (юр.)",
    "rate": "Количество ставок",
}


@dataclass(frozen=True)
class LinkRow:
    row_no: int  # номер строки листа
    key: str | None
    department: str
    block: str
    management: str
    legal_entity: str
    subdivision: str
    name: str
    rate: Decimal | None


@dataclass
class LinkParse:
    rows: list[LinkRow] = field(default_factory=list)
    # пропущенные строки без юр. должности: «управленческая без юридических» шаблона и
    # строки только с юрлицом
    management_only: int = 0


def _header(cell: object) -> str:
    """Нормализация заголовка — как org_import._header: trim, нижний регистр, пробелы."""
    return re.sub(r"\s+", " ", clean(cell).lower())


def link_columns(row: list[object]) -> dict[str, int]:
    """Поле -> индекс столбца по заголовкам строки."""
    heads = [_header(c) for c in row]
    found: dict[str, int] = {}
    for fld, names in LINK_COLUMNS.items():
        for name in names:
            if name in heads:
                found[fld] = heads.index(name)
                break
    return found


def missing_columns(cols: dict[str, int]) -> list[str]:
    """Обязательные столбцы, которых нет: юрлицо, юр. должность и ключ или управленческая."""
    missing = [f"«{LINK_TITLES[f]}»" for f in ("legal_entity", "name") if f not in cols]
    if "key" not in cols and "management" not in cols:
        missing.append(f"«{LINK_TITLES['key']}» или «{LINK_TITLES['management']}»")
    return missing


def _rate(value: object, row_no: int) -> Decimal | None:
    text = clean(value).replace(" ", "").replace(",", ".")
    if not text:
        return None
    try:
        rate = Decimal(text).quantize(_CENT, rounding=ROUND_HALF_UP)
    except InvalidOperation:
        rate = None
    if rate is None or not rate.is_finite() or rate < 0 or rate > RATE_MAX:
        raise AppError(
            422,
            f"Строка {row_no}: «{LINK_TITLES['rate']}» — не число от 0 до {RATE_MAX}",
        )
    return rate


def parse_link_file(rows: list[list[object]]) -> LinkParse:
    """Строки листа (строка i списка — строка i+1 листа) -> строки связки. Заголовок —
    в первых HEADER_PROBE строках. Строки без юр. должности пропускаются (с управленческой
    или юрлицом — считаются в management_only); юр. должность без юрлица — 422."""
    cols: dict[str, int] | None = None
    best: dict[str, int] = {}
    start = 0
    for i, head in enumerate(rows[:HEADER_PROBE]):
        cand = link_columns(head)
        if not missing_columns(cand):
            cols, start = cand, i + 1
            break
        if len(cand) > len(best):
            best = cand
    if cols is None:
        raise AppError(422, "Не найдены обязательные столбцы: " + ", ".join(missing_columns(best)))

    parsed = LinkParse()
    no_entity: list[int] = []
    for i, values in enumerate(rows[start:], start=start + 1):

        def cell(name: str, values: list[object] = values, cols: dict[str, int] = cols) -> object:
            j = cols.get(name)
            return values[j] if j is not None and j < len(values) else None

        text = {f: clean(cell(f)) for f in LINK_COLUMNS if f != "rate"}
        if not text["name"]:  # без юр. должности — пропуск (строка шаблона «нет юридических»)
            if text["key"] or text["management"] or text["legal_entity"]:
                parsed.management_only += 1
            continue
        if not text["legal_entity"]:  # юр. должность без юрлица не определить
            no_entity.append(i)
            continue
        for f in ("legal_entity", "subdivision", "name"):
            if len(text[f]) > TEXT_MAX:
                raise AppError(422, f"Строка {i}: «{LINK_TITLES[f]}» длиннее {TEXT_MAX} символов")
        parsed.rows.append(
            LinkRow(
                row_no=i,
                key=text["key"] or None,
                department=text["department"],
                block=text["block"],
                management=text["management"],
                legal_entity=text["legal_entity"],
                subdivision=text["subdivision"],
                name=text["name"],
                rate=_rate(cell("rate"), i),
            )
        )
    if no_entity:
        shown = ", ".join(str(n) for n in no_entity[:20]) + (" …" if len(no_entity) > 20 else "")
        raise AppError(
            422,
            f"«{LINK_TITLES['name']}» без «{LINK_TITLES['legal_entity']}» — строки {shown}",
        )
    return parsed


def _clean_part(text: str) -> str:
    """Пробельные символы схлопываются в пробел; запрещённые в именах файлов, управляющие и
    форматирующие символы (в том числе переопределение направления письма) заменяются на «_»."""
    return "".join(
        "_" if c in _FORBIDDEN_CHARS or unicodedata.category(c) in ("Cc", "Cf") else c
        for c in " ".join(text.split())
    )


def safe_filename(parts: list[str], ext: str, taken: set[str]) -> str:
    """«ДИ_<юрлицо>_<подразделение>_<должность>.<ext>»: пустые части пропускаются, символы
    `\\/:*?"<>|«»` заменяются на «_», длина вместе с расширением не больше FILENAME_MAX. Имя,
    уже занятое в архиве, получает суффикс _2, _3 …; регистр не различается (распаковка на
    macOS и Windows иначе перезаписала бы файл). Выбранное имя добавляется в taken — в нижнем
    регистре (casefold)."""
    ext = ext.lstrip(".")
    base = "_".join(["ДИ", *(c for c in map(_clean_part, parts) if c)])
    room = FILENAME_MAX - len(ext) - 1
    n = 1
    while True:
        suffix = "" if n == 1 else f"_{n}"
        name = f"{base[: room - len(suffix)].rstrip(' .')}{suffix}.{ext}"
        if name.casefold() not in taken:
            taken.add(name.casefold())
            return name
        n += 1


def safe_component(text: str, fallback: str) -> str:
    """Каталог архива (юрлицо, подразделение): та же очистка, не длиннее COMPONENT_MAX,
    без пробелов и точек по краям. Пустое имя, «.» и «..» (выход из каталога архива) —
    fallback."""
    clean = _clean_part(text)[:COMPONENT_MAX].strip(" .")
    return clean or fallback


def split_lines(text: str | None) -> list[str]:
    """Текст по строкам: пустые отбрасываются, пробелы по краям строки убираются."""
    return [line for line in (raw.strip() for raw in (text or "").splitlines()) if line]


def format_rate(rate: Decimal | None) -> str:
    """Ставки для текста: «1», «0,5», «1,25» (десятичная запятая, без хвостовых нулей)."""
    if rate is None:
        return ""
    return format(rate.normalize(), "f").replace(".", ",")
