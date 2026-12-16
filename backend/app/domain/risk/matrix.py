"""Правила матрицы рисков (FR-R-03…06): оценка по методологии, статусы, номера записей.
Чистые функции без I/O: ранги вероятности и карта зон передаются аргументами."""

from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from app.domain.risk.scoring import priority_code, score, zone_by_map

# статусы риска v3 (FR-R-06): названия — значения справочника контура по умолчанию
STATUS_OPEN = "open"
STATUS_IN_PROGRESS = "in_progress"
STATUS_ACCEPTED = "accepted"
STATUS_CLOSED = "closed"
BASE_STATUSES: tuple[tuple[str, str], ...] = (
    (STATUS_OPEN, "Открыт"),
    (STATUS_IN_PROGRESS, "В работе"),
    (STATUS_ACCEPTED, "Принят"),
    (STATUS_CLOSED, "Закрыт"),
)
# смысл статуса по началу названия: справочник можно переименовать, не теряя правил
_STATUS_PREFIX: tuple[tuple[str, str], ...] = (
    ("откр", STATUS_OPEN),
    ("в работ", STATUS_IN_PROGRESS),
    ("приня", STATUS_ACCEPTED),
    ("закр", STATUS_CLOSED),
)
ACCEPT_WITHOUT_DECISION_ZONE = "green"


@dataclass(frozen=True)
class Evaluation:
    """Код приоритета («B4»), балл и код зоны (None — кода нет в карте)."""

    priority_code: str
    score: int
    zone_code: str | None


def evaluate(
    level: int, probability: str, ranks: Mapping[str, int], cells: Mapping[str, str]
) -> Evaluation:
    """Оценка по версии методологии: балл = уровень × ранг, зона — только по карте.
    Неизвестная вероятность — KeyError (проверяется до вызова)."""
    code = priority_code(level, probability)
    return Evaluation(code, score(level, probability, ranks), zone_by_map(code, cells))


def status_kind(name: str | None) -> str | None:
    """Смысл статуса по названию: open | in_progress | accepted | closed; иное — None."""
    low = (name or "").strip().lower()
    for prefix, kind in _STATUS_PREFIX:
        if low.startswith(prefix):
            return kind
    return None


def acceptance_needs_decision(zone_code: str | None) -> bool:
    """«Принят» вне зелёной зоны (и без зоны) требует ссылки на решение комитета."""
    return zone_code != ACCEPT_WITHOUT_DECISION_ZONE


def next_code(codes: Iterable[str], prefix: str, width: int) -> str:
    """Следующий номер после наибольшего занятого: R-51 -> R-52, K-007 -> K-008.
    Номера удалённых записей не переиспользуются."""
    top = 0
    for code in codes:
        tail = code[len(prefix) :] if code.upper().startswith(prefix.upper()) else ""
        if tail.isdigit():
            top = max(top, int(tail))
    return f"{prefix}{top + 1:0{width}d}"


def normalize_code(value: str, prefix: str, width: int) -> str:
    """«r-1» -> «R-01», «K-4» -> «K-004»; лишние нули убираются («R-001» -> «R-01»).
    Не похоже на код с префиксом — возвращается как есть в верхнем регистре."""
    code = value.strip().upper()
    tail = code[len(prefix) :] if code.startswith(prefix.upper()) else ""
    return f"{prefix}{int(tail):0{width}d}" if tail.isdigit() else code


def code_number(code: str) -> int:
    """Числовая часть кода «R-07» -> 7 для естественной сортировки; без числа — 0."""
    digits = "".join(ch for ch in code if ch.isdigit())
    return int(digits) if digits else 0
