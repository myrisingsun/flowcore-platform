"""Этапы процессов (спринт 56, ADR-45): запись интервалов столбца «Этапы», пересечения,
удаление этапа из интервала; план загрузки этапов и гейтов. Названия — «Синт-…»."""

from datetime import datetime
from typing import Any

import pytest

from app.domain.process_stages import format_cell, overlapping, parse_cell, valid, without_stage


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, []),
        ("", []),
        (" ; ", []),
        (2, [(2, 2)]),
        (3.0, [(3, 3)]),
        ("2; 4–5", [(2, 2), (4, 5)]),
        ("4-5;2;", [(2, 2), (4, 5)]),
        ("1 — 3", [(1, 3)]),
        ("2\u00a0; 4\u20115", [(2, 2), (4, 5)]),
    ],
)
def test_parse_cell(raw: Any, expected: list[tuple[int, int]]) -> None:
    assert parse_cell(raw) == expected


@pytest.mark.parametrize(
    "raw",
    ["Синт", "2,4", "5–4", "1–3; 3", "2; 2", "1–2–3", 2.5, -1, datetime(2026, 5, 4), "2 4", "٢"],
)
def test_parse_cell_error_has_no_value(raw: Any) -> None:
    with pytest.raises(ValueError) as e:
        parse_cell(raw)
    assert str(e.value) == ""


def test_format_cell_round_trip() -> None:
    assert format_cell([(4, 5), (2, 2)]) == "2; 4–5"
    assert format_cell([]) is None
    assert parse_cell(format_cell([(1, 1), (2, 8)])) == [(1, 1), (2, 8)]


def test_overlap_includes_ends() -> None:
    assert overlapping([(1, 3), (3, 4)]) and not overlapping([(1, 2), (3, 4)])
    assert not valid([(2, 1)]) and valid([(1, 1), (2, 2)])


@pytest.mark.parametrize(
    ("interval", "number", "expected"),
    [((2, 4), 2, (3, 4)), ((2, 4), 4, (2, 3)), ((2, 4), 3, (2, 4)), ((2, 2), 2, None)],
)
def test_without_stage(
    interval: tuple[int, int], number: int, expected: tuple[int, int] | None
) -> None:
    assert without_stage(interval, number) == expected
