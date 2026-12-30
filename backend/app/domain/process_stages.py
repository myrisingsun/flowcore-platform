"""Интервалы этапов процесса (спринт 56, ADR-45): чистые функции над порядковыми номерами
этапов (1, 2, …).

Интервал — «с этапа — по этап» включительно; интервалы одного процесса не пересекаются,
несколько интервалов — повторы процесса, их порядок — по началу."""

import re
from collections.abc import Iterable, Mapping, Sequence

Interval = tuple[int, int]

_PART = re.compile(r"([0-9]{1,4})(?:\s*[-‐‑‒–—]\s*([0-9]{1,4}))?")


def reversed_interval(intervals: Iterable[Interval]) -> bool:
    """Есть интервал с концом раньше начала."""
    return any(end < start for start, end in intervals)


def overlapping(intervals: Iterable[Interval]) -> bool:
    """Есть общий этап у двух интервалов (концы включаются)."""
    ordered = sorted(intervals)
    return any(b[0] <= a[1] for a, b in zip(ordered, ordered[1:], strict=False))


def valid(intervals: Sequence[Interval]) -> bool:
    return not reversed_interval(intervals) and not overlapping(intervals)


def parse_cell(raw: object) -> list[Interval]:
    """Ячейка «2; 4–5» -> интервалы по началу; пусто — []. Дефис и тире равнозначны. Другой
    текст (в том числе дата, в которую Excel превращает «4-5»), перевёрнутый или
    пересекающийся интервал — ValueError (значение в текст ошибки не попадает)."""
    if raw is None:
        return []
    if isinstance(raw, float) and raw.is_integer():  # одиночный номер, введённый числом
        raw = int(raw)
    out: list[Interval] = []
    for part in str(raw).replace("\xa0", " ").split(";"):
        if not part.strip():
            continue
        found = _PART.fullmatch(part.strip())
        if found is None:
            raise ValueError
        start = int(found[1])
        out.append((start, int(found[2]) if found[2] else start))
    if not valid(out):
        raise ValueError
    return sorted(out)


def format_cell(intervals: Iterable[Interval]) -> str | None:
    """Интервалы -> «2; 4–5»; нет интервалов — None."""
    parts = [str(a) if a == b else f"{a}–{b}" for a, b in sorted(intervals)]
    return "; ".join(parts) or None


def without_stage(interval: Interval, number: int) -> Interval | None:
    """Интервал после удаления этапа number (номера — прежние, до сдвига): крайний этап
    отрезается, внутренний не меняет концов; от интервала ничего не осталось — None."""
    start, end = interval
    if start == number:
        start += 1
    if end == number:
        end -= 1
    return (start, end) if start <= end else None


def change_text(old: str | None, new: str | None) -> str:
    """Комментарий журнала об изменении этапов процесса: «было 2; 4–5, стало 3–4»."""
    return f"было {old or 'нет'}, стало {new or 'нет'}"


def merged_conditions(a: Mapping[int, set[int]], b: Mapping[int, set[int]]) -> dict[int, set[int]]:
    """Условия объединённого артефакта (условие -> значения): обязателен везде, где был
    обязателен любой из двух. Разные условия элемента действуют вместе («и»), значения одного —
    «или», поэтому остаются только условия, которые есть у обоих, с объединением значений:
    условие одного из них сузило бы другой. Нет условий у любого — нет и у результата."""
    return {c: a[c] | b[c] for c in a if c in b}
