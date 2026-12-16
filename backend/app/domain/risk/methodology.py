"""Методология рисков как версионируемый объект (FR-M-04, 07, 09, 11): проверка карты зон,
анализ влияния черновика на текущие оценки, дифф двух версий, нормо-срок грейда.
Чистые функции без I/O: методология и оценки передаются аргументами."""

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass

from app.domain.risk.scoring import ZONE_ORDER, priority_code, score, zone_by_map

LEVELS: tuple[int, ...] = (1, 2, 3, 4, 5)
NORM_UNITS: tuple[str, ...] = ("minutes", "hours", "work_days", "months")
# единица нормо-срока в тексте книги -> код сервиса (порядок: длинные формы раньше)
_UNIT_RE = re.compile(
    r"(\d+)\s*(р\.\s*д\.?|раб\.?\s*дн\w*|рабоч\w*\s+дн\w*|мин\w*|час\w*|ч\b\.?|мес\w*)",
    re.I,
)
_NUMBER_RE = re.compile(r"\d+")


@dataclass(frozen=True)
class MapWarning:
    """Предупреждение карты зон: kind — incomplete | unknown_zone | non_monotonic."""

    kind: str
    cell: str
    message: str


def check_zone_map(cells: Mapping[str, str], ranks: Mapping[str, int]) -> list[MapWarning]:
    """Полнота карты 5×5 (каждая ячейка «вероятность × уровень» назначена) и монотонность:
    зона по ZONE_ORDER не понижается с ростом уровня и ранга вероятности. Только
    предупреждения — сохранение карты они не запрещают (FR-M-04).

    cells — код ячейки («B4») -> код зоны; ranks — код вероятности -> ранг."""
    out: list[MapWarning] = []
    probs = sorted(ranks, key=lambda p: ranks[p])
    for level in LEVELS:
        for p in probs:
            code = priority_code(level, p)
            zone = cells.get(code)
            if zone is None:
                out.append(MapWarning("incomplete", code, f"Ячейке {code} не назначена зона"))
            elif zone not in ZONE_ORDER:
                out.append(MapWarning("unknown_zone", code, f"Ячейка {code}: неизвестная зона"))
    order = {z: i for i, z in enumerate(ZONE_ORDER)}
    for level in LEVELS:
        for i, p in enumerate(probs):
            code = priority_code(level, p)
            here = order.get(cells.get(code, ""))
            if here is None:
                continue
            neighbours = []
            if level < LEVELS[-1]:
                neighbours.append((priority_code(level + 1, p), "уровня последствий"))
            if i + 1 < len(probs):
                neighbours.append((priority_code(level, probs[i + 1]), "вероятности"))
            for other, axis in neighbours:
                there = order.get(cells.get(other, ""))
                if there is not None and there < here:
                    out.append(
                        MapWarning(
                            "non_monotonic",
                            other,
                            f"Зона понижается с ростом {axis}: {code} → {other}",
                        )
                    )
    return out


# ---------- анализ влияния ----------


@dataclass(frozen=True)
class CurrentAssessment:
    """Текущая оценка риска (последняя запись истории)."""

    risk: str
    level: int
    probability: str
    priority_code: str
    score: int
    zone: str | None


@dataclass(frozen=True)
class ImpactRow:
    risk: str
    old_code: str
    old_score: int
    old_zone: str | None
    new_code: str
    new_score: int
    new_zone: str | None

    @property
    def zone_changed(self) -> bool:
        return self.old_zone != self.new_zone


@dataclass(frozen=True)
class Impact:
    rows: tuple[ImpactRow, ...]
    total: int  # сколько оценок пересчитано
    zone_changed: int  # сколько рисков сменили зону


def reassess(
    level: int, probability: str, ranks: Mapping[str, int], cells: Mapping[str, str]
) -> tuple[str, int, str | None] | None:
    """Код, балл, зона по методологии; вероятности нет в шкале — None."""
    if probability.strip().upper() not in ranks:
        return None
    code = priority_code(level, probability)
    return code, score(level, probability, ranks), zone_by_map(code, cells)


def impact(
    assessments: Iterable[CurrentAssessment],
    ranks: Mapping[str, int],
    cells: Mapping[str, str],
) -> Impact:
    """Пересчёт текущих оценок по методологии (ранги и карта черновика): «было» — текущая
    оценка, «стало» — пересчёт; в rows — только риски, у которых изменился код, балл или зона
    (FR-M-09). Оценка с вероятностью вне шкалы не пересчитывается."""
    rows: list[ImpactRow] = []
    total = 0
    for a in assessments:
        new = reassess(a.level, a.probability, ranks, cells)
        if new is None:
            continue
        total += 1
        code, new_score, zone = new
        if (code, new_score, zone) != (a.priority_code, a.score, a.zone):
            rows.append(ImpactRow(a.risk, a.priority_code, a.score, a.zone, code, new_score, zone))
    rows.sort(key=lambda r: r.risk)
    return Impact(tuple(rows), total, sum(r.zone_changed for r in rows))


# ---------- дифф версий ----------

# раздел -> ключ записи -> поле -> значение (строкой; None — пусто)
Snapshot = Mapping[str, Mapping[str, Mapping[str, str | None]]]


@dataclass(frozen=True)
class DiffItem:
    """change — changed | added | removed; для added/removed field пустое."""

    section: str
    key: str
    field: str
    change: str
    a: str | None
    b: str | None


def diff_versions(a: Snapshot, b: Snapshot) -> list[DiffItem]:
    """Различия двух версий по разделам (ячейки карты, шкалы, критерии, пороги, зоны, грейды,
    правила, параметры рейтинга): изменённые поля, добавленные и удалённые записи.
    Порядок — разделы и ключи как в a, затем новые из b."""
    out: list[DiffItem] = []
    for section in _union(a, b):
        sa, sb = a.get(section, {}), b.get(section, {})
        for key in _union(sa, sb):
            ra, rb = sa.get(key), sb.get(key)
            if ra is None and rb is not None:
                out.append(DiffItem(section, key, "", "added", None, _summary(rb)))
            elif rb is None and ra is not None:
                out.append(DiffItem(section, key, "", "removed", _summary(ra), None))
            elif ra is not None and rb is not None:
                for fld in _union(ra, rb):
                    va, vb = ra.get(fld), rb.get(fld)
                    if va != vb:
                        out.append(DiffItem(section, key, fld, "changed", va, vb))
    return out


def _union[T](a: Mapping[str, T], b: Mapping[str, T]) -> list[str]:
    return list(a) + [k for k in b if k not in a]


def _summary(row: Mapping[str, str | None]) -> str:
    return "; ".join(f"{k}: {v}" for k, v in row.items() if v is not None)


# ---------- нормо-срок грейда ----------


def parse_norm_term(text: str | None) -> tuple[int | None, str | None]:
    """Нормо-срок из текста, если он однозначен: ровно одно число в тексте, и при нём
    единица минуты / часы / р.д. / месяцы («≤ 3 р.д. / немедленно» -> (3, work_days)).
    Диапазоны, несколько чисел, календарные дни — (None, None)."""
    if not text or len(_NUMBER_RE.findall(text)) != 1:
        return None, None
    m = _UNIT_RE.search(text)
    if m is None:
        return None, None
    unit = m.group(2).lower()
    if unit.startswith("мин"):
        code = "minutes"
    elif unit.startswith(("ч", "час")):
        code = "hours"
    elif unit.startswith("мес"):
        code = "months"
    else:
        code = "work_days"
    return int(m.group(1)), code
