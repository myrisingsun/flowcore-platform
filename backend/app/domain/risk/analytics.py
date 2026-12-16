"""Срезы и аналитика модуля рисков (FR-S-01…05): агрегаты сводной, тепловой карты и
дашборда, сравнение снимков, динамика исполнения мероприятий. Чистые функции без I/O и
системных часов: «сегодня», риски и мероприятия передаются аргументами.

Факт — риск (или риск в снимке) с ключами измерений: измерение может иметь несколько
значений (типы последствий, юрлица, процессы), пустое — ключ NONE. Риск в ячейке сводной
и в итогах строк/колонок считается один раз."""

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from app.domain.risk.actions import CANCELLED, CONFIRMED, DONE, is_overdue
from app.domain.risk.matrix import code_number
from app.domain.risk.scoring import ZONE_ORDER

NONE = "none"  # ключ пустого значения измерения
TOTAL = "__total__"  # ключ итога строки / колонки
STRICT = ("orange", "red")
NEW, CLOSED, ZONE_UP, ZONE_DOWN, CHANGED, SAME = (
    "новый",
    "исключён",
    "зона выше",
    "зона ниже",
    "оценка изменена",
    "без изменений",
)
_EVAL_KEYS = ("priority_code", "score", "zone_code")


# ---------- агрегаты ----------


@dataclass(frozen=True)
class Fact:
    """Риск среза: id (уникален в срезе), балл и зона по режиму среза, ключи измерений,
    id просроченных мероприятий риска."""

    id: str
    code: str
    score: int | None
    zone: str | None
    dims: Mapping[str, tuple[str, ...]]
    overdue: frozenset[int] = frozenset()

    def keys(self, dim: str) -> tuple[str, ...]:
        return self.dims.get(dim) or (NONE,)


@dataclass(frozen=True)
class Measures:
    """Значения ячейки: число рисков, средний (ROUND(…;1) как в листе 4) и максимальный
    балл, число в оранжевой и красной зоне, число просроченных мероприятий (мероприятие
    нескольких рисков ячейки — один раз), id фактов."""

    count: int
    avg_score: Decimal | None
    max_score: int | None
    orange: int
    red: int
    overdue_actions: int
    ids: tuple[str, ...]


def round1(values: Sequence[int]) -> Decimal | None:
    """Среднее с округлением до 0,1 половиной от нуля — ROUND(AVERAGE(…);1) Excel."""
    if not values:
        return None
    return (Decimal(sum(values)) / len(values)).quantize(Decimal("0.1"), ROUND_HALF_UP)


def measure(facts: Iterable[Fact]) -> Measures:
    items = list(facts)
    scores = [f.score for f in items if f.score is not None]
    overdue: set[int] = set()
    for f in items:
        overdue |= f.overdue
    return Measures(
        count=len(items),
        avg_score=round1(scores),
        max_score=max(scores) if scores else None,
        orange=sum(f.zone == "orange" for f in items),
        red=sum(f.zone == "red" for f in items),
        overdue_actions=len(overdue),
        ids=tuple(f.id for f in items),
    )


@dataclass(frozen=True)
class Pivot:
    """Сводная: значения ячеек (строка, колонка), итоги строк и колонок, общий итог.
    Ключи строк и колонок — встреченные значения измерений (порядок задаёт вызывающий)."""

    rows: tuple[str, ...]
    cols: tuple[str, ...]
    cells: Mapping[tuple[str, str], Measures]
    row_totals: Mapping[str, Measures]
    col_totals: Mapping[str, Measures]
    total: Measures


def pivot(facts: Sequence[Fact], rows: str, cols: str | None) -> Pivot:
    """Строки × колонки по двум измерениям (cols None — одна колонка «Всего»). Факт с
    несколькими значениями измерения попадает в каждую свою строку/колонку; в итогах
    строки, колонки и общем итоге — один раз."""
    by_cell: dict[tuple[str, str], list[Fact]] = {}
    by_row: dict[str, list[Fact]] = {}
    by_col: dict[str, list[Fact]] = {}
    for f in facts:
        rkeys = f.keys(rows)
        ckeys = f.keys(cols) if cols else (TOTAL,)
        for r in rkeys:
            by_row.setdefault(r, []).append(f)
            for c in ckeys:
                by_cell.setdefault((r, c), []).append(f)
        for c in ckeys:
            by_col.setdefault(c, []).append(f)
    return Pivot(
        rows=tuple(by_row),
        cols=tuple(by_col),
        cells={k: measure(v) for k, v in by_cell.items()},
        row_totals={k: measure(v) for k, v in by_row.items()},
        col_totals={k: measure(v) for k, v in by_col.items()},
        total=measure(facts),
    )


def matches_cells(fact: Fact, cells: Iterable[tuple[str, str]]) -> bool:
    """Факт попадает в ячейку: для каждого измерения ключ ячейки среди ключей факта."""
    return all(key in fact.keys(dim) for dim, key in cells)


def process_group(number: str) -> str:
    """Группа процесса для срезов — номер уровня 2 («2.2.4» -> «2.2», «3» -> «3»)."""
    return ".".join(number.split(".")[:2])


@dataclass(frozen=True)
class Share:
    key: str
    count: int
    share: Decimal  # доля от total, 0…1 с точностью 0,0001


def concentration(keys: Iterable[str], total: int) -> list[Share]:
    """Концентрация (владельцев): число и доля рисков по ключу, по убыванию числа."""
    counts: dict[str, int] = {}
    for k in keys:
        counts[k] = counts.get(k, 0) + 1
    ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
    return [
        Share(
            k,
            n,
            (Decimal(n) / total).quantize(Decimal("0.0001"), ROUND_HALF_UP)
            if total
            else Decimal(0),
        )
        for k, n in ordered
    ]


# ---------- сравнение снимков (FR-S-04) ----------


def _zone_rank(code: Any) -> int | None:
    return ZONE_ORDER.index(code) if code in ZONE_ORDER else None


def compare_change(a: Mapping[str, Any] | None, b: Mapping[str, Any] | None) -> str:
    """Вид изменения риска между снимками: новый, исключён, зона выше/ниже, оценка
    изменена (код или балл при той же зоне), без изменений."""
    if a is None:
        return NEW
    if b is None:
        return CLOSED
    ra, rb = _zone_rank(a.get("zone_code")), _zone_rank(b.get("zone_code"))
    if ra is not None and rb is not None and ra != rb:
        return ZONE_UP if rb > ra else ZONE_DOWN
    return CHANGED if any(a.get(k) != b.get(k) for k in _EVAL_KEYS) else SAME


@dataclass(frozen=True)
class DiffRow:
    code: str
    a: Mapping[str, Any] | None
    b: Mapping[str, Any] | None
    change: str

    @property
    def score_delta(self) -> int | None:
        sa = (self.a or {}).get("score")
        sb = (self.b or {}).get("score")
        return sb - sa if isinstance(sa, int) and isinstance(sb, int) else None


@dataclass(frozen=True)
class SnapshotDiff:
    """Строка на каждый риск из любого снимка (по порядку кодов) и матрица переходов
    зон 4×4 (из зоны «было» в зону «стало», только риски с зоной в обоих снимках)."""

    rows: tuple[DiffRow, ...]
    transitions: Mapping[tuple[str, str], tuple[str, ...]] = field(default_factory=dict)

    @property
    def changed(self) -> tuple[DiffRow, ...]:
        return tuple(r for r in self.rows if r.change != SAME)


def snapshot_diff(
    items_a: Sequence[Mapping[str, Any]], items_b: Sequence[Mapping[str, Any]]
) -> SnapshotDiff:
    """Сравнение рисков двух снимков по коду; строки — по порядку номеров R-NN."""
    ia = {str(i["code"]): i for i in items_a}
    ib = {str(i["code"]): i for i in items_b}
    codes = sorted(set(ia) | set(ib), key=lambda c: (code_number(c), c))
    rows = tuple(
        DiffRow(c, ia.get(c), ib.get(c), compare_change(ia.get(c), ib.get(c))) for c in codes
    )
    trans: dict[tuple[str, str], list[str]] = {(x, y): [] for x in ZONE_ORDER for y in ZONE_ORDER}
    for r in rows:
        za, zb = (r.a or {}).get("zone_code"), (r.b or {}).get("zone_code")
        if za in ZONE_ORDER and zb in ZONE_ORDER:
            trans[(str(za), str(zb))].append(r.code)
    return SnapshotDiff(rows, {k: tuple(v) for k, v in trans.items()})


# ---------- динамика исполнения (FR-S-03) ----------


@dataclass(frozen=True)
class ActionFacts:
    id: int
    status: str
    due_plan: date | None
    due_fact: date | None
    confirmed_on: date | None


@dataclass(frozen=True)
class MonthStat:
    month: str  # «2026-10»
    done: int  # выполнено (факт исполнения в месяце, статус «Выполнено» или «Подтверждено»)
    confirmed: int  # подтверждено контролем в месяце
    overdue: int  # срок в месяце, не выполнено в срок (просрочено сейчас или факт позже срока)


def last_months(today: date, n: int = 12) -> list[tuple[int, int]]:
    """n месяцев по текущий включительно, по возрастанию: [(год, месяц), …]."""
    out = []
    y, m = today.year, today.month
    for _ in range(n):
        out.append((y, m))
        y, m = (y, m - 1) if m > 1 else (y - 1, 12)
    return out[::-1]


def late(a: ActionFacts, today: date) -> bool:
    """Не выполнено в срок: просрочено сейчас или выполнено позже срока (отменённые — нет)."""
    if a.status == CANCELLED or a.due_plan is None:
        return False
    if is_overdue(a.due_plan, a.status, today):
        return True
    return a.status in (DONE, CONFIRMED) and a.due_fact is not None and a.due_fact > a.due_plan


def execution_by_month(actions: Iterable[ActionFacts], today: date, n: int = 12) -> list[MonthStat]:
    """Динамика исполнения по месяцам за n месяцев по текущий включительно."""
    months = last_months(today, n)
    stats = {ym: [0, 0, 0] for ym in months}

    def bump(d: date | None, i: int) -> None:
        if d is not None and (d.year, d.month) in stats:
            stats[(d.year, d.month)][i] += 1

    for a in actions:
        if a.status in (DONE, CONFIRMED):
            bump(a.due_fact, 0)
        if a.status == CONFIRMED:
            bump(a.confirmed_on, 1)
        if late(a, today):
            bump(a.due_plan, 2)
    return [MonthStat(f"{y:04d}-{m:02d}", *stats[(y, m)]) for y, m in months]
