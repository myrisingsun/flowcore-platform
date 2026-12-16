"""Типы расчётного ядра (ARCHITECTURE §6.1). Только Decimal, без I/O."""

from collections.abc import Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Literal

from app.domain.reference import NormStatus

CalcType = Literal["fixed", "driver"]

# Параметры-перечисления/даты: не участвуют в числовых формулах напрямую.
TEXT_PARAMS = frozenset({"P10", "P11", "P22", "P24", "P25"})


def to_decimal(value: object) -> Decimal:
    """Число из ввода; пусто/не число = 0 (как N() в Excel)."""
    if value is None or isinstance(value, bool):
        return Decimal(0)
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float | str):
        text = str(value).strip().replace(",", ".")
        if not text:
            return Decimal(0)
        try:
            result = Decimal(text)
        except ArithmeticError:
            return Decimal(0)
        return result if result.is_finite() else Decimal(0)
    return Decimal(0)


def norm_text(value: object) -> str:
    """Текст перечисления: без пробелов по краям и регистра."""
    return "" if value is None else str(value).strip().casefold()


@dataclass(frozen=True, slots=True)
class PositionDef:
    key: str
    calc_type: CalcType
    driver_code: str | None = None
    norm_input: Decimal | None = None
    base_min: int = 0
    business_unit: str = ""
    subdivision: str = ""
    department: str = ""
    block: str = ""
    name: str = ""


@dataclass(frozen=True, slots=True)
class DriverDef:
    code: str
    base_value: Decimal | None = None


@dataclass(frozen=True, slots=True)
class ObjectParams:
    """P01–P26, F1–F5, K. Числа — `numbers`, перечисления — `texts` (нормализованы)."""

    numbers: Mapping[str, Decimal] = field(default_factory=dict)
    texts: Mapping[str, str] = field(default_factory=dict)

    @classmethod
    def from_mapping(cls, raw: Mapping[str, object]) -> "ObjectParams":
        numbers: dict[str, Decimal] = {}
        texts: dict[str, str] = {}
        for code, value in raw.items():
            if code in TEXT_PARAMS:
                texts[code] = norm_text(value)
            elif code == "K" and (value is None or str(value).strip() == ""):
                continue  # пустой K = 1
            else:
                numbers[code] = to_decimal(value)
        return cls(numbers=numbers, texts=texts)

    def num(self, code: str) -> Decimal:
        return self.numbers.get(code, Decimal(0))

    def text(self, code: str) -> str:
        return self.texts.get(code, "")

    @property
    def k(self) -> Decimal:
        """Коэффициент одновременности; пусто = 1."""
        return self.numbers.get("K", Decimal(1))


@dataclass(frozen=True, slots=True)
class DriverValue:
    s0: Decimal
    s1: Decimal


@dataclass(frozen=True, slots=True)
class PositionResult:
    key: str
    business_unit: str
    subdivision: str
    department: str
    block: str
    name: str
    calc_type: CalcType
    driver_code: str | None
    fact: int
    base_min: int
    norm_applied: Decimal | None
    norm_status: NormStatus
    driver_s0: Decimal | None
    driver_s1: Decimal | None
    fte_s0: Decimal
    fte_s1: Decimal
    units_s0: int
    units_s1: int

    @property
    def delta_units(self) -> int:
        return self.units_s1 - self.units_s0

    @property
    def delta_fte(self) -> Decimal:
        return self.fte_s1 - self.fte_s0

    @property
    def dev_fact(self) -> int:
        return self.units_s1 - self.fact


@dataclass(frozen=True, slots=True)
class Totals:
    fact: int = 0
    units_s0: int = 0
    units_s1: int = 0
    fte_s0: Decimal = Decimal(0)
    fte_s1: Decimal = Decimal(0)

    @property
    def delta_units(self) -> int:
        return self.units_s1 - self.units_s0

    @property
    def delta_fte(self) -> Decimal:
        return self.fte_s1 - self.fte_s0

    @property
    def dev_fact(self) -> int:
        return self.units_s1 - self.fact


@dataclass(frozen=True, slots=True)
class CalcResult:
    positions: list[PositionResult]
    drivers: dict[str, DriverValue]
    by_business_unit: dict[str, Totals]
    by_subdivision: dict[tuple[str, str], Totals]
    total: Totals
