"""Чистые правила справочников: ключ должности, статус норматива, валидации (без I/O)."""

import re
from decimal import Decimal
from typing import Literal

DEFAULT_DEPARTMENT = "Операционная дирекция"
# блок руководства департамента: пустой блок и это название — один блок (ADR-15)
EMPTY_BLOCK = "Руководство департамента"
ABSENT_MARK = "[нет в оргструктуре]"
DRIVER_CODE_RE = re.compile(r"^D(0[1-9]|1[0-9]|2[0-5])$")

NormStatus = Literal["fixed", "input", "from_fact", "undefined"]

# контакты сотрудника (ПДн, ADR-16): размеры колонок org_rows.email / org_rows.phone
EMAIL_MAX = 320
PHONE_MAX = 50
# простой адрес: без ? & # / : — значение из файла не дописывает параметры в mailto:
_EMAIL_RE = re.compile(r"^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$")


def clean(value: object) -> str:
    """Строка из ячейки: None -> '', неразрывные пробелы -> обычные, trim."""
    if value is None:
        return ""
    return str(value).replace("\xa0", " ").strip()


def normalize_position(raw: object) -> str:
    """Текст до первой «(», trim (seed/positions.json -> key_rule)."""
    return clean(raw).split("(", 1)[0].strip()


def make_key(department: object, block: object, position: object) -> str:
    dep = clean(department) or DEFAULT_DEPARTMENT
    return f"{dep}|{clean(block)}|{normalize_position(position)}"


def block_key(block: str | None) -> str:
    """Ключ блока в департаменте: пустой блок (None или '') и буквальный EMPTY_BLOCK —
    один блок «Руководство департамента», иначе в департаменте два узла с одним именем."""
    return "" if not block or block == EMPTY_BLOCK else block


def position_label(department: str, block: str | None, position_norm: str) -> str:
    """Подпись должности «Должность — Блок — Департамент» (список в шаблоне оргструктуры,
    столбец «Матричное подчинение»). Пустой блок записывается как EMPTY_BLOCK."""
    return f"{position_norm} — {block_key(block) or EMPTY_BLOCK} — {department}"


# линейные выражения (аудит безопасности спринта 30): тире — после схлопывания пробелов,
# в скобках — без «(», иначе длинная ячейка из пробелов или «(» разбирается за O(n²)
_SPACES_RE = re.compile(r"\s+")
_DASH_RE = re.compile(r" ?[—–-] ?")
_PAREN_RE = re.compile(r"\([^()]*\)")


def label_match_key(text: str) -> str:
    """Ключ сравнения подписей: без учёта регистра, «ё» и «е» равны, тире «—», «–» и «-»
    равны и пробелы вокруг них не важны, лишние пробелы схлопнуты. Уточнения в скобках
    отброшены: в подписи должность — до «(» (normalize_position), а вписать её могут
    с уточнением, как в столбце «Должность»."""
    value = _PAREN_RE.sub(" ", clean(text)).lower().replace("ё", "е")
    value = _SPACES_RE.sub(" ", value)
    return _DASH_RE.sub("-", value).strip()


def normalize_email(raw: object) -> tuple[str | None, bool]:
    """Почта из ячейки: trim, нижний регистр. Возвращает (почта, некорректна): пусто —
    (None, False); не простой адрес (нет «@» или домена, пробелы, ? & # / :, длиннее
    EMAIL_MAX) — (None, True)."""
    value = clean(raw).lower()
    if not value:
        return None, False
    if len(value) > EMAIL_MAX or _EMAIL_RE.match(value) is None:
        return None, True
    return value, False


def normalize_phone(raw: object) -> str | None:
    """Телефон из ячейки как есть (trim), не длиннее PHONE_MAX; число Excel без «.0»."""
    if isinstance(raw, float) and raw.is_integer():
        raw = int(raw)
    return clean(raw)[:PHONE_MAX].strip() or None


def is_absent_in_org(block: str | None) -> bool:
    """Позиции seed «… [нет в оргструктуре]» не имеют факта и не считаются исчезнувшими."""
    return block is not None and ABSENT_MARK in block


def norm_status(
    calc_type: str,
    norm_input: Decimal | None,
    driver_base_value: Decimal | None,
    fact: int,
) -> NormStatus:
    """ARCHITECTURE §6.2 п.4."""
    if calc_type == "fixed":
        return "fixed"
    if norm_input is not None:
        return "input"
    if driver_base_value is not None and driver_base_value > 0 and fact > 0:
        return "from_fact"
    return "undefined"


def is_valid_driver_code(code: str) -> bool:
    return DRIVER_CODE_RE.match(code) is not None


def validate_norm(value: Decimal) -> str | None:
    if not value.is_finite() or value <= 0:
        return "Норматив должен быть больше нуля"
    return None


def validate_base_min(value: int) -> str | None:
    if value < 0:
        return "Базовая численность должна быть целым числом не меньше нуля"
    return None
