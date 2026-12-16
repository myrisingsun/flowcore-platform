"""Чистые функции срезов (спринт 21): сводная с измерениями из нескольких значений,
округление среднего как ROUND(…;1) Excel, просроченные мероприятия без повторов,
сравнение снимков и матрица переходов, динамика исполнения по месяцам."""

from datetime import date
from decimal import Decimal

from app.domain.risk.analytics import (
    NONE,
    TOTAL,
    ActionFacts,
    Fact,
    compare_change,
    concentration,
    execution_by_month,
    last_months,
    matches_cells,
    measure,
    pivot,
    process_group,
    round1,
    snapshot_diff,
)


def fact(code: str, score: int | None, zone_code: str | None, overdue: set[int] = frozenset(),
         **dims: tuple[str, ...]) -> Fact:  # fmt: skip
    return Fact(code, code, score, zone_code, dims, frozenset(overdue))


def test_round1_half_up() -> None:
    assert round1([2, 2, 2, 3]) == Decimal("2.3")  # 2.25 -> 2.3 (Excel), не 2.2
    assert round1([1, 1, 2]) == Decimal("1.3")
    assert round1([]) is None


def test_measure_overdue_once() -> None:
    m = measure([fact("R-01", 8, "orange", {1, 2}), fact("R-02", 12, "red", {2})])
    assert (m.count, m.avg_score, m.max_score, m.orange, m.red, m.overdue_actions) == (
        2, Decimal("10.0"), 12, 1, 1, 2
    )  # fmt: skip


def test_pivot_multi_values_and_totals() -> None:
    facts = [
        fact("R-01", 4, "yellow", consequence=("ФИН", "ЮР"), zone=("yellow",)),
        fact("R-02", 5, "orange", consequence=("ФИН",), zone=("orange",)),
        fact("R-03", None, None),
    ]
    p = pivot(facts, "consequence", "zone")
    assert set(p.rows) == {"ФИН", "ЮР", NONE}
    assert p.cells[("ФИН", "yellow")].count == 1 and p.cells[("ЮР", "yellow")].count == 1
    assert p.row_totals["ФИН"].count == 2
    assert p.col_totals["yellow"].count == 1  # R-01 в колонке один раз
    assert p.total.count == 3 and p.cells[(NONE, NONE)].ids == ("R-03",)
    single = pivot(facts, "zone", None)
    assert set(single.cols) == {TOTAL} and single.total.count == 3
    assert matches_cells(facts[0], [("consequence", "ЮР"), ("zone", "yellow")])
    assert not matches_cells(facts[1], [("consequence", "ЮР")])
    assert matches_cells(facts[2], [("consequence", NONE)])


def test_process_group_and_concentration() -> None:
    assert (process_group("2.2.4"), process_group("1.1"), process_group("3")) == ("2.2", "1.1",
                                                                                  "3")  # fmt: skip
    shares = concentration(["a"] * 19 + ["b"] * 12 + ["c"] * 20, 51)
    assert [(s.key, s.count) for s in shares] == [("c", 20), ("a", 19), ("b", 12)]
    assert shares[1].share == Decimal("0.3725")


def test_snapshot_diff_self_is_empty() -> None:
    items = [
        {"code": "R-01", "priority_code": "B4", "score": 8, "zone_code": "orange"},
        {"code": "R-10", "priority_code": "A1", "score": 1, "zone_code": "green"},
        {"code": "R-02", "priority_code": "C2", "score": 6, "zone_code": "yellow"},
    ]
    d = snapshot_diff(items, items)
    assert d.changed == () and [r.code for r in d.rows] == ["R-01", "R-02", "R-10"]
    assert sum(len(v) for (x, y), v in d.transitions.items() if x != y) == 0
    assert d.transitions[("orange", "orange")] == ("R-01",) and len(d.transitions) == 16


def test_snapshot_diff_changes() -> None:
    a = [
        {"code": "R-01", "priority_code": "B4", "score": 8, "zone_code": "orange"},
        {"code": "R-02", "priority_code": "C2", "score": 6, "zone_code": "yellow"},
    ]
    b = [{"code": "R-01", "priority_code": "E5", "score": 25, "zone_code": "red"},
         {"code": "R-03", "priority_code": "A1", "score": 1, "zone_code": "green"}]  # fmt: skip
    d = snapshot_diff(a, b)
    kinds = {r.code: r.change for r in d.rows}
    assert kinds == {"R-01": "зона выше", "R-02": "исключён", "R-03": "новый"}
    assert d.rows[0].score_delta == 17 and d.transitions[("orange", "red")] == ("R-01",)
    same_zone = {"priority_code": "B3", "score": 6, "zone_code": "yellow"}
    assert compare_change({**same_zone, "score": 5}, same_zone) == "оценка изменена"


def test_execution_by_month() -> None:
    today = date(2026, 1, 15)
    assert last_months(today, 3) == [(2025, 11), (2025, 12), (2026, 1)]
    acts = [
        ActionFacts(1, "done", date(2026, 1, 20), date(2026, 1, 10), None),
        ActionFacts(2, "confirmed", date(2025, 12, 1), date(2025, 12, 5), date(2026, 1, 3)),
        ActionFacts(3, "in_progress", date(2025, 12, 20), None, None),
        ActionFacts(4, "cancelled", date(2025, 12, 20), None, None),
        ActionFacts(5, "planned", date(2026, 2, 1), None, None),
    ]
    stats = {m.month: m for m in execution_by_month(acts, today, 3)}
    assert (stats["2026-01"].done, stats["2026-01"].confirmed) == (1, 1)
    assert stats["2025-12"].done == 1
    # просрочено в декабре: №3 (срок прошёл) и №2 (факт позже срока); отменённая — нет
    assert stats["2025-12"].overdue == 2 and stats["2026-01"].overdue == 0
