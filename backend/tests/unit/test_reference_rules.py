from decimal import Decimal

import pytest

from app.domain.reference import (
    is_absent_in_org,
    is_valid_driver_code,
    make_key,
    norm_status,
    normalize_email,
    normalize_phone,
    normalize_position,
    validate_base_min,
    validate_norm,
)


def test_normalize_position_cuts_at_first_paren() -> None:
    assert normalize_position("  CEO (в оргструктуре) (доп.) ") == "CEO"
    assert normalize_position("Менеджер") == "Менеджер"
    assert normalize_position(None) == ""


def test_make_key_empty_department_and_block() -> None:
    assert make_key("Отдел А", "Блок Б", "Аналитик (ведущий)") == "Отдел А|Блок Б|Аналитик"
    assert make_key(None, "Блок", "Аналитик") == "Операционная дирекция|Блок|Аналитик"
    assert make_key(" ", None, "Аналитик") == "Операционная дирекция||Аналитик"
    assert make_key("Отдел\xa0А", "", "Аналитик") == "Отдел А||Аналитик"


def test_absent_mark() -> None:
    assert is_absent_in_org("Отдел заселения [нет в оргструктуре]")
    assert not is_absent_in_org("Руководство")
    assert not is_absent_in_org(None)


@pytest.mark.parametrize(
    ("calc_type", "norm", "base", "fact", "expected"),
    [
        ("fixed", Decimal("5"), Decimal("10"), 3, "fixed"),
        ("driver", Decimal("5"), None, 0, "input"),
        ("driver", None, Decimal("10"), 4, "from_fact"),
        ("driver", None, Decimal("10"), 0, "undefined"),
        ("driver", None, Decimal("0"), 4, "undefined"),
        ("driver", None, None, 4, "undefined"),
    ],
)
def test_norm_status(
    calc_type: str, norm: Decimal | None, base: Decimal | None, fact: int, expected: str
) -> None:
    assert norm_status(calc_type, norm, base, fact) == expected


def test_driver_code_range() -> None:
    assert is_valid_driver_code("D01") and is_valid_driver_code("D25")
    assert not is_valid_driver_code("D00")
    assert not is_valid_driver_code("D26")
    assert not is_valid_driver_code("d05")


def test_validations() -> None:
    assert validate_norm(Decimal("0.5")) is None
    assert validate_norm(Decimal("0")) is not None
    assert validate_norm(Decimal("-1")) is not None
    assert validate_base_min(0) is None
    assert validate_base_min(-1) is not None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (None, (None, False)),
        ("  ", (None, False)),
        (" Synt-001@Example.INVALID ", ("synt-001@example.invalid", False)),
        ("synt-001", (None, True)),
        ("synt 001@example.invalid", (None, True)),
        ("@example.invalid", (None, True)),
        ("synt@@example.invalid", (None, True)),
        ("s" * 320 + "@example.invalid", (None, True)),
        # параметры mailto: из файла не проходят (ADR-16)
        ("synt-001@example.invalid?bcc=synt-002@example.invalid", (None, True)),
        ("synt-001@example.invalid&body=x", (None, True)),
        ("synt-001@example.invalid#x", (None, True)),
        ("synt-001@localhost", (None, True)),
        ("synt.o'neil@example.invalid", (None, True)),
        ("synt_1+tag@sub.example.invalid", ("synt_1+tag@sub.example.invalid", False)),
    ],
)
def test_normalize_email(raw: object, expected: tuple[str | None, bool]) -> None:
    assert normalize_email(raw) == expected


def test_normalize_phone() -> None:
    assert normalize_phone(None) is None and normalize_phone("  ") is None
    assert normalize_phone(" +7 000 000-00-01 ") == "+7 000 000-00-01"
    assert normalize_phone(70000000001) == "70000000001"
    assert normalize_phone(70000000001.0) == "70000000001"
    assert normalize_phone("0" * 60) == "0" * 50
