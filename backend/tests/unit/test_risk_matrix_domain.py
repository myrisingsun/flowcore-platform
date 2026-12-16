"""Чистые правила матрицы рисков (спринт 17): оценка по карте, статусы, номера записей."""

import pytest

from app.domain.risk import (
    DEFAULT_RANKS,
    Evaluation,
    acceptance_needs_decision,
    code_number,
    evaluate,
    flag_fragments,
    mask_person_names,
    next_code,
    normalize_code,
    status_kind,
    strip_parens,
)

CELLS = {"A5": "orange", "C2": "yellow", "B4": "orange", "A1": "green"}


@pytest.mark.parametrize(
    ("level", "prob", "expected"),
    [
        (5, "A", Evaluation("A5", 5, "orange")),  # зона только по карте, не по баллу
        (2, "c", Evaluation("C2", 6, "yellow")),
        (4, "B", Evaluation("B4", 8, "orange")),
        (3, "E", Evaluation("E3", 15, None)),  # нет в карте
    ],
)
def test_evaluate(level: int, prob: str, expected: Evaluation) -> None:
    assert evaluate(level, prob, DEFAULT_RANKS, CELLS) == expected


def test_evaluate_unknown_probability() -> None:
    with pytest.raises(KeyError):
        evaluate(1, "F", DEFAULT_RANKS, CELLS)


@pytest.mark.parametrize(
    ("name", "kind"),
    [
        ("Открыт", "open"),
        ("В работе", "in_progress"),
        ("Принят", "accepted"),
        ("принят решением комитета", "accepted"),
        ("Закрыт", "closed"),
        ("Прочее", None),
        (None, None),
    ],
)
def test_status_kind(name: str | None, kind: str | None) -> None:
    assert status_kind(name) == kind


def test_acceptance_needs_decision() -> None:
    assert not acceptance_needs_decision("green")
    assert all(acceptance_needs_decision(z) for z in ("yellow", "orange", "red", None))


def test_next_code_and_number() -> None:
    assert next_code(["R-01", "R-51", "R-07", "x"], "R-", 2) == "R-52"
    assert next_code([], "R-", 2) == "R-01"
    assert next_code(["K-007", "k-012"], "K-", 3) == "K-013"
    assert next_code(["R-99"], "R-", 2) == "R-100"
    assert sorted(["R-10", "R-2", "R-01"], key=code_number) == ["R-01", "R-2", "R-10"]


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Тестов Т.Т.", "[ФИО скрыто]"),
        ("Тестов Т. Т.", "[ФИО скрыто]"),
        ("Т.Т. Тестов", "[ФИО скрыто]"),
        ("Т. Т. Тестова-Пробная", "[ФИО скрыто]"),
        ("ГД Тестов Т.Т.; ФД Пробная А.Б.", "ГД [ФИО скрыто]; ФД [ФИО скрыто]"),
        ("Главный инженер (Тестов Т.Т.)", "Главный инженер ([ФИО скрыто])"),
        ("и т.д.; Р-2.3-01; УК 2.2.4", "и т.д.; Р-2.3-01; УК 2.2.4"),
        ("Главный инженер", "Главный инженер"),
        ("Доложил Т.Т. Тестов", "[ФИО скрыто]"),  # перекрытие форм — маскируется целиком
        (None, ""),
    ],
)
def test_mask_person_names(text: str | None, expected: str) -> None:
    assert mask_person_names(text) == expected


def test_personal_flag_fragments() -> None:
    # незакрытая пометка не захватывает текст в скобках
    assert flag_fragments("Директор [уточнить статус (Тестов Т.Т.)") == [
        ("clarify", "Директор [уточнить статус")
    ]
    assert flag_fragments("[уточнить: Тестов Т.Т.] (Т.Т. Тестов)", personal=True) == [
        ("clarify", "[уточнить: [ФИО скрыто]]")
    ]
    assert strip_parens("Служба (Т.Т. Тестов) [уточнить]") == "Служба [уточнить]"


def test_normalize_code() -> None:
    assert normalize_code("r-1", "R-", 2) == "R-01"
    assert normalize_code(" R-001 ", "R-", 2) == "R-01"
    assert normalize_code("k-4", "K-", 3) == "K-004"
    assert normalize_code("R-123", "R-", 2) == "R-123"
    assert normalize_code("нет", "R-", 2) == "НЕТ"
