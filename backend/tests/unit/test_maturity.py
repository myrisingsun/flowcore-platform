from decimal import Decimal

from app.domain.maturity import (
    IT_LEVELS,
    IT_MAX_LEVEL,
    IT_METHODOLOGY,
    IT_MIN_LEVEL,
    LEVELS,
    count_items,
    coverage,
    in_subtree,
    it_zone,
    subtree,
    zone_counts,
)

NUMBERS = ["1.1", "1.1.1", "1.10", "1.10.2", "2.1", "2.1.1.1"]


def test_levels_scale() -> None:
    assert list(LEVELS) == [0, 1, 2, 3, 4, 5]
    assert LEVELS[0] == "Не выполняется" and LEVELS[5] == "Оптимизируемый"


def test_subtree_by_number_prefix() -> None:
    assert subtree(NUMBERS, "1.1") == ["1.1", "1.1.1"]  # 1.10 — не потомок 1.1
    assert subtree(NUMBERS, "2.1") == ["2.1", "2.1.1.1"]  # пропуск уровня не теряет потомка
    assert in_subtree("1.10.2", "1.10") and not in_subtree("1.10.2", "1.1")


def test_coverage_counts_only_assessed() -> None:
    # 1 + 3 + 4 = 8 / 3 = 2.666… -> 2.67; неоценённые (1.10, 1.10.2) не входят в среднее
    c = coverage(["1.1", "1.1.1", "2.1", "1.10", "1.10.2"], {"1.1": 1, "1.1.1": 3, "2.1": 4})
    assert c.avg == Decimal("2.67") and c.assessed == 3 and c.total == 5


def test_coverage_rounding_and_empty() -> None:
    assert coverage(["a", "b"], {"a": 0, "b": 1}).avg == Decimal("0.50")
    # 1/8 = 0.125 -> 0.13 (ROUND_HALF_UP, не банковское)
    eight = [str(i) for i in range(8)]
    assert coverage(eight, {"0": 1, **dict.fromkeys(eight[1:], 0)}).avg == Decimal("0.13")
    c = coverage(["a", "a"], {})
    assert c.avg is None and c.assessed == 0 and c.total == 1


def test_it_levels_scale() -> None:
    assert list(IT_LEVELS) == list(range(IT_MIN_LEVEL, IT_MAX_LEVEL + 1)) == [1, 2, 3, 4, 5]
    assert list(IT_LEVELS.values()) == [
        "Начальный",
        "Ограниченный",
        "Средний",
        "Расширенный",
        "Высокий",
    ]


def test_it_methodology_zones() -> None:
    assert [it_zone(k) for k in IT_LEVELS] == ["low", "low", "ok", "ok", "high"]
    assert {k: z.name for k, z in IT_METHODOLOGY.zones.items()} == {
        "low": "Недостаточно",
        "ok": "Эффективно",
        "high": "Избыточно",
    }
    assert [lv.process_fit for lv in IT_METHODOLOGY.levels.values()] == [
        "Нет",
        "Низкое",
        "Среднее",
        "Высокое",
        "Очень высокое",
    ]
    assert [lv.integration for lv in IT_METHODOLOGY.levels.values()] == [
        "Нет",
        "Низкая",
        "Средняя",
        "Высокая",
        "Очень высокая",
    ]
    for lv in IT_METHODOLOGY.levels.values():
        assert lv.description and lv.systems and lv.business_fit


def test_zone_counts() -> None:
    levels = {"a": 1, "b": 2, "c": 3, "d": 4, "e": 5, "x": 5}
    # повтор номера — один раз; x вне numbers не считается; f не оценён
    assert zone_counts(["a", "a", "b", "c", "d", "e", "f"], levels) == {
        "low": 2,
        "ok": 2,
        "high": 1,
        "unassessed": 1,
    }
    assert zone_counts([], levels) == {"low": 0, "ok": 0, "high": 0, "unassessed": 0}


def test_count_items_per_process() -> None:
    items = {"1.1": [1, 2, 2], "1.1.1": [2], "2.1": [3]}
    # повтор номера и повтор системы у процесса считаются один раз; вне numbers — не считаются
    assert count_items(["1.1", "1.1", "1.1.1", "1.10"], items) == {1: 1, 2: 2}
    assert count_items([], items) == {}
