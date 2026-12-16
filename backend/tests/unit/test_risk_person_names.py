"""Детектор ФИО модуля рисков (ADR-07) и ключи досопоставления текстов с ФИО: формы
«Фамилия И.О.» / «И.О. Фамилия» без учёта регистра, полные ФИО по отчеству; названия
должностей, органов и адреса не срабатывают. Имена — вымышленные «Тестов Т.Т.»."""

import pytest

from app.domain.risk import contains_person_name, mask_person_names, public_text
from app.domain.risk.linking import (
    HASH_PREFIX,
    PositionName,
    Resolver,
    alias_group_id,
    alias_norm,
    group_id,
    lookup_alias,
    match_key,
)

PERSONS = [
    "Тестов Т.Т.",
    "тестов т.т.",
    "ТЕСТОВ Т.Т.",
    "Тестов Т. Т.",
    "Т.Т. Тестов",
    "т.т. тестов",
    "Тестова-Пробная Т.Т.",
    "Тестов Тест Тестович",
    "тестов тест тестович",
    "Тест Тестович",
    "Тестова Теста Тестовна",
    "Пробная Проба Пробовна",
    "Теста Тестинична",
    "Кузьма Кузьмич",
    "Главный инженер Тестов Т.Т",  # точка в конце срезана strip_notes
    "Доложил Т.Т. Тестов",
]
# должности и органы из фикстур и синтетической книги, адреса, сокращения
NOT_PERSONS = [
    "Главный инженер",
    "Генеральный директор",
    "Финансовый директор",
    "Заместитель генерального директора по эксплуатации",
    "Заместитель генерального директора по правовым вопросам",
    "Директор по развитию",
    "Руководитель клиентского сервиса",
    "Инженер по охране труда",
    "Диспетчер",
    "Должность 1",
    "Служба качества",
    "Внутренний аудит",
    "Технический директор / главный инженер",
    "и.о. главного инженера",
    "И.О. Главного инженера",
    "контроль, в т.ч. обходы, и т.д.",
    "т.е. диспетчер",
    "ООО «Синт-УК»",
    "ЖК Синтетика, корпус 1",
    "г. Москва, ул. Вымышленная, 1",
    "Р-2.3-01; УК 2.2.4",
    "Оценка условна, сумма типична",
    "Склад кирпич",
    "см. п. 3.2",
    "",
    None,
]


@pytest.mark.parametrize("text", PERSONS)
def test_person_names_detected_and_masked(text: str) -> None:
    assert contains_person_name(text)
    masked = mask_person_names(text)
    assert "[ФИО скрыто]" in masked and not contains_person_name(masked)
    assert "Тест" not in masked and "тест" not in masked.lower().replace("[фио скрыто]", "")


@pytest.mark.parametrize("text", NOT_PERSONS)
def test_positions_are_not_person_names(text: str | None) -> None:
    assert not contains_person_name(text)
    assert mask_person_names(text) == (text or "")


def test_public_text() -> None:
    assert public_text("Главный инженер (Тестов Т.Т.) [уточнить]") == "Главный инженер"
    assert public_text("Главный инженер Тестов Т.Т.") == "Главный инженер [ФИО скрыто]"
    assert public_text("Главный инженер; Тестов Тест Тестович") == ("Главный инженер; [ФИО скрыто]")
    assert public_text("  ") is None and public_text(None) is None


def test_group_id_and_hashed_alias() -> None:
    key = match_key("Тестов Т.Т.")
    gid = group_id(key)
    assert len(gid) == 16 and gid == group_id(match_key(" тестов  т.т. "))
    # текст без ФИО хранится ключом, с ФИО — хэшем (сам текст в БД не пишется)
    assert alias_norm("главный инженер", False) == "главный инженер"
    norm = alias_norm(key, True)
    assert norm.startswith(HASH_PREFIX) and "тестов" not in norm
    assert alias_group_id(norm) == gid and alias_group_id("главный инженер") == group_id(
        "главный инженер"
    )
    assert lookup_alias({norm: "k"}, key) == "k" and lookup_alias({norm: "k"}, "x") is None
    res = Resolver([PositionName("k", "Главный инженер")], {norm: "k"})
    assert res.resolve("Тестов Т.Т.") == "k"
