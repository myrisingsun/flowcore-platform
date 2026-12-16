"""Подписи должностей и их сравнение (спринт 30, матричное подчинение). Данные синтетические."""

import time

import pytest

from app.domain.reference import EMPTY_BLOCK, block_key, label_match_key, position_label


@pytest.mark.parametrize(
    ("block", "expected"),
    [
        (None, ""),
        ("", ""),
        (EMPTY_BLOCK, ""),
        ("Синт-Блок", "Синт-Блок"),
    ],
)
def test_block_key(block: str | None, expected: str) -> None:
    assert block_key(block) == expected


def test_position_label_format_and_empty_block() -> None:
    assert (
        position_label("Синт-Деп", "Синт-Блок", "Синт-Инженер")
        == "Синт-Инженер — Синт-Блок — Синт-Деп"
    )
    # пустой блок и «Руководство департамента» — одна подпись
    expected = f"Синт-Инженер — {EMPTY_BLOCK} — Синт-Деп"
    assert position_label("Синт-Деп", None, "Синт-Инженер") == expected
    assert position_label("Синт-Деп", "", "Синт-Инженер") == expected
    assert position_label("Синт-Деп", EMPTY_BLOCK, "Синт-Инженер") == expected


def test_label_match_key_ignores_case_spaces_and_dash_kind() -> None:
    label = position_label("Синт-Деп", "Синт-Блок", "Синт-Инженер")
    for variant in (
        "синт-инженер - синт-блок -  синт-деп",
        "СИНТ-ИНЖЕНЕР – Синт-Блок – Синт-Деп",
        "  Синт-Инженер   —   Синт-Блок —Синт-Деп  ",
        "Синт-Инженер\xa0-\xa0Синт-Блок\xa0-\xa0Синт-Деп",
        "Синт-Инженер-Синт-Блок-Синт-Деп",
    ):
        assert label_match_key(variant) == label_match_key(label), variant


def test_label_match_key_yo_and_inner_spaces() -> None:
    assert label_match_key("Ёлка  Синт — Блок") == label_match_key("елка синт-блок")
    assert label_match_key("Синт Инженер — Блок") != label_match_key("Синт-Инженер — Блок")
    assert label_match_key("") == ""


def test_label_match_key_drops_parenthetical_qualifier() -> None:
    """В подписи — нормализованная должность (текст до «(»): уточнение в скобках не мешает."""
    label = position_label("Синт-Деп", "Синт-Блок", "Синт-Инженер")
    for variant in (
        "Синт-Инженер (ведущий) — Синт-Блок — Синт-Деп",
        "синт-инженер(ведущий) - синт-блок - синт-деп",
        "Синт-Инженер (ведущий, 1 кат.) — Синт-Блок — Синт-Деп",
    ):
        assert label_match_key(variant) == label_match_key(label), variant
    # скобки в названии блока — так же: с ними и без них одна подпись
    assert label_match_key(
        position_label("Синт-Деп", "Синт-Отдел (СО)", "Синт-Инженер")
    ) == label_match_key("Синт-Инженер — Синт-Отдел — Синт-Деп")


@pytest.mark.parametrize(
    "text",
    ["x" + " " * 31_998 + "x", "(" * 32_000],
    ids=["spaces-without-dash", "open-parens-without-close"],
)
def test_label_match_key_is_linear_on_long_cell(text: str) -> None:
    """Ячейка в 32 000 символов (пробелы без тире, «(» без «)») сравнивается за линейное время:
    без квадратичного перебора регулярных выражений (аудит безопасности спринта 30)."""
    started = time.perf_counter()
    label_match_key(text)
    assert time.perf_counter() - started < 0.1
