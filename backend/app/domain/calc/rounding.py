"""Округление штатных единиц: ceil(round(max(0, fte − G09), 3)) — ROUNDUP(ROUND(…;3);0)."""

from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal

_THOUSANDTH = Decimal("0.001")


def round3(value: Decimal) -> Decimal:
    return value.quantize(_THOUSANDTH, rounding=ROUND_HALF_UP)


def units_from_fte(fte: Decimal, threshold: Decimal) -> int:
    """Штатные единицы по потребности FTE и порогу G09 (без учёта base_min)."""
    rounded = round3(max(Decimal(0), fte - threshold))
    return int(rounded.to_integral_value(rounding=ROUND_CEILING))
