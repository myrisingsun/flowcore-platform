"""Индекс процесса — код по карте (спринт 34, ADR-24): чистые функции services.process_codes."""

import pytest

from app.services.process_codes import (
    LETTERS,
    MAP_CODE_MAX_LENGTH,
    child_prefix,
    is_index,
    next_child,
    next_head,
    suggest_code,
    used_heads,
)

# коды контура «как у Застройщика»: стандартные и исторические нестандартные
DEVELOPER = [
    "А", "А.1", "А.2", "Б", "В", "В.1", "В.1.1", "В.1.3", "Д.2", "Д.3", "Д.4", "Д.5", "Д.6",
    "Д.9*", "Д.2–Д.6", "Ш / Щ", "Щ.1", "Щ.2", "Щ.3", "Щ.4", "Щ.4.1", "Щ.5", "Ч / Ц.4",
    "вид бизнеса", "—", "С.6", None, "",
]  # fmt: skip


def test_letters() -> None:
    assert len(LETTERS) == 28
    assert not set("ЁЙЪЫЬ") & set(LETTERS)


@pytest.mark.parametrize("code", ["А", "А1", "А.1", "А.1.2", "Я12.3.40", " Б.7 "])
def test_is_index(code: str) -> None:
    assert is_index(code)


@pytest.mark.parametrize(
    "code",
    [None, "", " ", "Д.9*", "Ш / Щ", "вид бизнеса", "—", "А.01", "А0", "А.", "а.1", "A.1",
     "АБ", "Ё", "А.1.", "1.А", "Д.2–Д.6"],
)  # fmt: skip
def test_is_not_index(code: str | None) -> None:
    assert not is_index(code)


@pytest.mark.parametrize(
    ("codes", "heads"),
    [
        (["Ш / Щ"], {"Ш", "Щ"}),
        (["Д.2–Д.6"], {"Д"}),
        (["Ч / Ц.4"], {"Ч", "Ц"}),
        (["А1.2"], {"А1"}),
        (["А.1", "Б", "В.1.1", "Д.9*"], {"А", "Б", "В", "Д"}),
        (["вид бизнеса", "—", None, ""], set()),
        (["АБ", "2А", "Аб"], set()),
        ([], set()),
    ],
)
def test_used_heads(codes: list[str | None], heads: set[str]) -> None:
    assert used_heads(codes) == heads


def test_next_head() -> None:
    assert next_head([]) == "А"
    assert next_head([None, "вид бизнеса"]) == "А"
    assert next_head(["А", "Б.1"]) == "В"
    # у Застройщика свободны П, Э, Ю, Я (здесь — все, кроме занятых DEVELOPER)
    staging = [c for c in LETTERS if c not in "ПЭЮЯ"]
    assert next_head(staging) == "П"
    assert next_head([*staging, "П.1"]) == "Э"
    # буквы закончились — буква с цифрой
    assert next_head(list(LETTERS)) == "А1"
    assert next_head([*LETTERS, "А1.1"]) == "Б1"
    assert next_head([*LETTERS, *(f"{c}1" for c in LETTERS)]) == "А2"
    # «А1» как буква с цифрой не занимает букву «А»
    assert next_head(["А1"]) == "А"


@pytest.mark.parametrize(
    ("parent", "children", "prefix"),
    [
        ("А", [], "А"),
        (" А.1 ", ["Б.7"], "А.1"),
        ("А1", [], "А1"),
        ("Ш / Щ", ["Щ.1", "Щ.2", "Щ.3", "Щ.4", "Щ.5"], "Щ"),
        ("Д.2–Д.6", ["Д.2", "Д.3", "Д.4", "Д.5", "Д.6", "Д.9*"], "Д"),
        ("вид бизнеса", [], None),
        ("вид бизнеса", ["А", "Б"], None),  # дети без сегмента «.N»
        ("—", ["А.1", "Б.1"], None),  # разные префиксы
        (None, ["В.1.1", "В.1.3", None, "текст"], "В.1"),
        (None, [], None),
        ("", [None], None),
    ],
)
def test_child_prefix(parent: str | None, children: list[str | None], prefix: str | None) -> None:
    assert child_prefix(parent, children) == prefix


def test_next_child() -> None:
    assert next_child("Д", ["Д.1", "Д.2", "Д.3", "Д.4", "Д.5", "Д.6", "Д.9*"]) == "Д.10"
    assert next_child("Д", ["Д.1.1"]) == "Д.2"
    # «префикс.N» в любом месте кода, но не продолжение слова или кода
    assert next_child("Д", ["Д.12", "Д1.40", "ДД.50", "Е.60", "Д.2–Д.70", None]) == "Д.71"
    assert next_child("Д", ["Д.2–Д.6"]) == "Д.7"
    assert next_child("Ц", ["Ч / Ц.4"]) == "Ц.5"
    assert next_child("А", ["БА.1", "Б.А.2", "А1.3", "А.x"]) == "А.1"
    assert next_child("А", []) == "А.1"
    assert next_child("В.1", ["В.1.1", "В.1.3", "В.1", "В.10.5"]) == "В.1.4"
    assert next_child("Щ", DEVELOPER) == "Щ.6"
    assert next_child("Д", DEVELOPER) == "Д.10"


def test_suggest_code() -> None:
    # новый тип — без кода
    assert suggest_code(None, None, [], DEVELOPER) is None
    # процесс в типе — свободная буква, если в контуре есть коды по схеме (в УК — нет)
    assert suggest_code(1, None, ["А", "Б"], DEVELOPER) == "Г"
    assert suggest_code(1, "вид бизнеса", [], [*LETTERS]) == "А1"
    assert suggest_code(1, None, [], [None, "вид бизнеса", "—"]) is None
    assert suggest_code(1, None, [], ["Блок Б", "вид бизнеса", "—"]) is None
    assert suggest_code(1, None, [], ["А"]) == "Б"
    assert suggest_code(1, None, [], ["Блок Б", "В.1"]) == "А"  # «Блок Б» занимает Б
    assert suggest_code(1, None, [], ["А", "Блок Б"]) == "В"
    assert suggest_code(1, None, [], []) is None
    # подпроцесс — по коду родителя, по кодам детей, иначе вручную
    assert suggest_code(2, "А", ["А.1", "А.2"], DEVELOPER) == "А.3"
    assert suggest_code(3, "В.1", ["В.1.1", "В.1.3"], DEVELOPER) == "В.1.4"
    assert suggest_code(2, "Ш / Щ", ["Щ.1", "Щ.5"], DEVELOPER) == "Щ.6"
    assert suggest_code(3, "Д.2–Д.6", ["Д.2", "Д.9*"], DEVELOPER) == "Д.10"
    assert suggest_code(2, "вид бизнеса", [], DEVELOPER) is None
    assert suggest_code(4, None, [], []) is None
    # подсказка длиннее столбца map_code — без кода
    long_parent = "А" + ".1" * 49
    assert len(long_parent) == MAP_CODE_MAX_LENGTH - 1
    assert suggest_code(2, long_parent, [], [long_parent]) is None
    fits = "А1" + ".1" * 49  # ровно MAP_CODE_MAX_LENGTH символов — подставляется
    assert len(fits) == MAP_CODE_MAX_LENGTH
    assert suggest_code(2, "А1" + ".1" * 48, [], []) == fits
    # коды контура — однократно итерируемые
    assert suggest_code(2, "А", [], iter(["А.4"])) == "А.5"
    assert suggest_code(1, None, [], iter(["А"])) == "Б"
