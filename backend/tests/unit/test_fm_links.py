"""Разбор колонки «Бизнес-процессы» ФМ на синтетических текстах."""

from app.services.fm_import import parse_process_links


def links(text: str | None) -> list[tuple[str, str]]:
    return [(n, r) for n, r, _ in parse_process_links(text)]


def test_markers_split_roles() -> None:
    text = "Владеет:\n1.1. Процесс А\n\nУчаствует:\n1.2. Процесс Б\n2.7.6.1 Процесс В"
    assert links(text) == [("1.1", "owner"), ("1.2", "participant"), ("2.7.6.1", "participant")]


def test_markers_case_and_synonyms() -> None:
    text = "ВЛАДЕЛЕЦ 3.1; участник 3.2, 3.3. владеет - 4.1"
    assert links(text) == [
        ("3.1", "owner"),
        ("3.2", "participant"),
        ("3.3", "participant"),
        ("4.1", "owner"),
    ]


def test_without_markers_is_participant() -> None:
    assert links("2.1.1, 2.1.2. и 10.3") == [
        ("2.1.1", "participant"),
        ("2.1.2", "participant"),
        ("10.3", "participant"),
    ]


def test_duplicates_owner_wins() -> None:
    text = "Участвует: 2.4. Продукт\nВладеет: 2.4 Продукт\nУчаствует: 2.4."
    assert links(text) == [("2.4", "owner")]
    assert links("Владеет: 1.1\nУчаствует: 1.1.") == [("1.1", "owner")]
    assert links("1.5 1.5. 1.5") == [("1.5", "participant")]


def test_trailing_dot_and_raw_fragment() -> None:
    out = parse_process_links("Владеет:\n2.7.6.1. Разработка стадии РД\n3.5.")
    assert out == [
        ("2.7.6.1", "owner", "2.7.6.1. Разработка стадии РД"),
        ("3.5", "owner", "3.5."),
    ]


def test_no_numbers() -> None:
    assert links(None) == []
    assert links("") == []
    assert links("Владеет: [дополнить по интервью], 1 шт., пункт 7") == []
