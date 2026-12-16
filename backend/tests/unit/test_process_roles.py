"""Текст роли процесса из должности и сотрудников (спринт 27, ADR-15). ФИО — вымышленные."""

import pytest

from app.domain.process_roles import is_vacant, role_text, short_fio


@pytest.mark.parametrize(
    ("fio", "short"),
    [
        ("Синт-Иванова Мария Петровна", "Синт-Иванова М.П."),
        ("Синт-Орлов Б.Б.", "Синт-Орлов Б.Б."),
        ("Синт-Орлов Б. Б.", "Синт-Орлов Б.Б."),
        ("Синт-Ким Сергей", "Синт-Ким С."),
        ("  Синт-Ли   анна  ", "Синт-Ли А."),
        ("Синт-Моно", "Синт-Моно"),
    ],
)
def test_short_fio(fio: str, short: str) -> None:
    assert short_fio(fio) == short


# единое правило вакансии сервиса (органиграмма, роли процесса, назначения рисков); SQL-двойник
# services.orgchart.vacant_sql сверяется с ним на БД (tests/api/test_orgchart.py)
VACANT = [None, "", "  ", "\t\n", "Вакансия", "вакансия (декрет)", "ВАКАНСИЯ", "Синт-вакансия"]
NOT_VACANT = ["Синт-Сотрудник 001", "Синт-Ваканов И.И.", "x"]


@pytest.mark.parametrize("fio", VACANT)
def test_is_vacant(fio: str | None) -> None:
    assert is_vacant(fio)


@pytest.mark.parametrize("fio", NOT_VACANT)
def test_not_vacant(fio: str) -> None:
    assert not is_vacant(fio)


def test_role_text() -> None:
    assert role_text("Инженер", ["Синт-Орлов Борис Б.", None, "Синт-Орлов Борис Б."]) == (
        "Инженер — Синт-Орлов Б.Б."
    )
    assert role_text("Инженер", ["Синт-Орлов Б.Б.", "Синт-Ким Сергей"]) == (
        "Инженер — Синт-Орлов Б.Б., Синт-Ким С."
    )
    assert role_text("Аналитик", [None, "Вакансия"]) == "Аналитик — вакансия"
    assert role_text("Аналитик", []) == "Аналитик — вакансия"
