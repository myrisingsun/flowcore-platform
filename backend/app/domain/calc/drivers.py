"""Вклад нового объекта в драйверы D01–D25 (seed/drivers.json → object_contribution)."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal

from app.domain.calc.types import ObjectParams

ZERO = Decimal(0)
ONE = Decimal(1)


@dataclass(frozen=True, slots=True)
class ContribContext:
    obj: ObjectParams
    settings: Mapping[str, Decimal]

    def p(self, code: str) -> Decimal:
        return self.obj.num(code)

    def g(self, code: str) -> Decimal:
        return self.settings.get(code, ZERO)

    @property
    def km(self) -> Decimal:
        """Коэффициент масштаба: 2, если P02 ≥ G07 или P01 ≥ G08, иначе 1."""
        if self.p("P02") >= self.g("G07") or self.p("P01") >= self.g("G08"):
            return Decimal(2)
        return ONE

    @property
    def kc(self) -> Decimal:
        """Коэффициент класса по P10; иначе 1."""
        by_class = {"премиум": "G04", "бизнес": "G05", "комфорт": "G06"}
        code = by_class.get(self.obj.text("P10"))
        return self.g(code) if code else ONE

    @property
    def k(self) -> Decimal:
        return self.obj.k


Contribution = Callable[[ContribContext], Decimal]


def _yes(c: ContribContext, code: str) -> bool:
    return c.obj.text(code) == "да"


def _d01(c: ContribContext) -> Decimal:
    return ONE


def _d02(c: ContribContext) -> Decimal:
    return c.p("F1")


def _d03(c: ContribContext) -> Decimal:
    return c.p("F1") * c.km * c.kc


def _d04(c: ContribContext) -> Decimal:
    return c.p("F1") * min(c.p("P01"), Decimal(3))


def _d05(c: ContribContext) -> Decimal:
    return c.p("F1") * c.p("P02") / Decimal(1000)


def _d06(c: ContribContext) -> Decimal:
    return c.p("F2") * c.p("P01")


def _d07(c: ContribContext) -> Decimal:
    return c.p("F2") * c.p("P21") * c.k


def _d08(c: ContribContext) -> Decimal:
    return c.p("P23") if c.p("F1") == ONE or c.p("F2") == ONE else ZERO


def _d09(c: ContribContext) -> Decimal:
    return c.p("F3")


def _d10(c: ContribContext) -> Decimal:
    return c.p("F3") * c.p("P06")


def _d11(c: ContribContext) -> Decimal:
    return c.p("F3") * c.p("P17") * c.k


def _d12(c: ContribContext) -> Decimal:
    return c.p("F3") * c.p("P08")


def _d13(c: ContribContext) -> Decimal:
    return c.p("F4") * c.p("P19") * c.k


def _d14(c: ContribContext) -> Decimal:
    return c.p("F5")


def _d15(c: ContribContext) -> Decimal:
    return c.p("F5") * c.p("P06")


def _d16(c: ContribContext) -> Decimal:
    return c.p("P26")


def _d17(c: ContribContext) -> Decimal:
    return ONE if _yes(c, "P24") else ZERO


def _d18(c: ContribContext) -> Decimal:
    return ONE if _yes(c, "P25") else ZERO


def _d19(c: ContribContext) -> Decimal:
    return ZERO  # портфельный: S0 = S1 = G01


def _d20(c: ContribContext) -> Decimal:
    return ZERO  # второй проход: сумма штатных единиц (engine)


def _d21(c: ContribContext) -> Decimal:
    return c.p("F2")


def _d22(c: ContribContext) -> Decimal:
    return ONE if c.p("F1") + c.p("F2") + c.p("F3") + c.p("F4") > 0 else ZERO


def _d23(c: ContribContext) -> Decimal:
    return _d15(c) * c.g("G03")


def _d24(c: ContribContext) -> Decimal:
    return ONE if c.p("F4") + c.p("F5") > 0 else ZERO


def _d25(c: ContribContext) -> Decimal:
    return _d08(c) + _d21(c)


DRIVER_CONTRIBUTIONS: dict[str, Contribution] = {
    "D01": _d01,
    "D02": _d02,
    "D03": _d03,
    "D04": _d04,
    "D05": _d05,
    "D06": _d06,
    "D07": _d07,
    "D08": _d08,
    "D09": _d09,
    "D10": _d10,
    "D11": _d11,
    "D12": _d12,
    "D13": _d13,
    "D14": _d14,
    "D15": _d15,
    "D16": _d16,
    "D17": _d17,
    "D18": _d18,
    "D19": _d19,
    "D20": _d20,
    "D21": _d21,
    "D22": _d22,
    "D23": _d23,
    "D24": _d24,
    "D25": _d25,
}
