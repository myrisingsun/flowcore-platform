"""Чистые правила модуля рисков (app.domain.risk): код, балл, зона, разбор текстов книги v3."""

from datetime import date, datetime
from decimal import Decimal

import pytest

from app.domain.risk import (
    flag_fragments,
    level_from_text,
    links_remainder,
    normalize_name,
    normalize_risk_code,
    normalize_text,
    parse_date,
    parse_fin_threshold,
    parse_process_refs,
    parse_rating_params,
    parse_risk_refs,
    parse_vnd_refs,
    priority_code,
    quality_flags,
    score,
    split_semicolon,
    strip_notes,
    zone_by_map,
    zone_code_by_name,
)
from tests.fixtures.risk_v3_book import ZONE_MAP


@pytest.mark.parametrize(
    ("level", "prob", "code", "points"),
    [(4, "B", "B4", 8), (5, "A", "A5", 5), (1, "a", "A1", 1), (3, " e ", "E3", 15)],
)
def test_priority_and_score(level: int, prob: str, code: str, points: int) -> None:
    assert priority_code(level, prob) == code
    assert score(level, prob) == points


def test_score_custom_ranks_and_unknown() -> None:
    assert score(2, "B", {"B": 3}) == 6
    with pytest.raises(KeyError):
        score(2, "F")


def test_zone_from_map_not_score() -> None:
    assert zone_by_map("A5", ZONE_MAP) == ZONE_MAP["A5"]
    assert zone_code_by_name(ZONE_MAP["A5"]) == "orange"  # балл 5, зона — оранжевая
    assert zone_code_by_name(ZONE_MAP["B2"]) == "yellow"
    assert zone_by_map(" b4 ", ZONE_MAP) == ZONE_MAP["B4"]
    assert zone_by_map("F9", ZONE_MAP) is None
    assert zone_code_by_name("Желтая зона") == "yellow"
    assert zone_code_by_name("Синяя") is None


def test_split_and_normalize() -> None:
    assert split_semicolon("Мера один; мера два;\nмера три.;  ") == [
        "Мера один",
        "мера два",
        "мера три",
    ]
    assert split_semicolon(None) == []
    assert strip_notes("Главный инженер (врио) [уточнить]") == "Главный инженер"
    assert normalize_name("  Главный  Инженер (врио)") == "главный инженер"
    assert normalize_text("Мера  Один.") == "мера один"


def test_quality_flags() -> None:
    assert quality_flags("Текст [Уточнить] и [разрыв]") == ["clarify", "gap"]
    assert quality_flags(None) == []
    assert flag_fragments("Есть [уточнить: объём] и [расхождение с v2]") == [
        ("clarify", "[уточнить: объём]"),
        ("mismatch", "[расхождение с v2]"),
    ]
    assert flag_fragments("[юрлицо уточнить]") == []


def test_references() -> None:
    text = "Чек-лист A; Р-2.3-01, Р-2.4-01; УК 2.2.4; от 01.09.2026; 1.1.1"
    assert parse_vnd_refs(text) == ["Р-2.3-01", "Р-2.4-01"]
    assert parse_process_refs(text) == ["2.2.4", "1.1.1"]
    assert links_remainder(text, ["Р-2.3-01", "Р-2.4-01", "2.2.4", "1.1.1"]) == (
        "Чек-лист A; от 01.09.2026"
    )
    assert parse_risk_refs("R-1, R-03 и R-01; Р-12") == ["R-01", "R-03", "R-12"]
    assert normalize_risk_code(" r-7 ") == "R-07"
    assert normalize_risk_code("нет") is None


def test_level_and_thresholds() -> None:
    assert level_from_text("4. Высокая угроза — часть") == (4, "Высокая угроза — часть")
    assert level_from_text("Без номера") == (None, "Без номера")
    assert parse_fin_threshold("до 100 тыс. ₽") == (None, Decimal(100_000))
    assert parse_fin_threshold("100 тыс. – 1 млн ₽") == (Decimal(100_000), Decimal(1_000_000))
    assert parse_fin_threshold("1 – 10 млн ₽; доначисления") == (
        Decimal(1_000_000),
        Decimal(10_000_000),
    )
    assert parse_fin_threshold("> 40 млн ₽") == (Decimal(40_000_000), None)
    assert parse_fin_threshold("без суммы") == (None, None)


def test_dates_and_rating() -> None:
    assert parse_date("01.09.2026") == date(2026, 9, 1)
    assert parse_date(datetime(2026, 9, 1, 10, 0)) == date(2026, 9, 1)
    assert parse_date("[уточнить]") is None
    assert parse_date("31.02.2026") is None
    assert parse_rating_params("Балл группы = 10 − (число × коэффициент / 3)") == (
        Decimal(10),
        Decimal(3),
    )
    assert parse_rating_params(None) == (Decimal(10), Decimal(3))
