"""Контуры данных (ADR-08). Перечень и названия — в таблице contours; здесь — допустимые коды
для валидации заголовка X-Contour и правила, зависящие от контура."""

from typing import Literal, get_args

from app.core.errors import AppError

ContourCode = Literal["developer", "mc"]
DEVELOPER: ContourCode = "developer"
MC: ContourCode = "mc"
CONTOUR_CODES: tuple[str, ...] = get_args(ContourCode)

# префикс номера запроса: developer — ЧС-ГГГГ-NNN, mc — УК-ЧС-ГГГГ-NNN
_NUMBER_PREFIX: dict[str, str] = {DEVELOPER: "ЧС", MC: "УК-ЧС"}
# контуры, для которых загружена методика расчёта
_CALC_CONTOURS: set[str] = {DEVELOPER}
# контуры, в которых доступен модуль «Управление рисками» (ADR-09, ADR-39): оба,
# данные и методика — по контуру
RISK_CONTOURS: frozenset[str] = frozenset({DEVELOPER, MC})


def number_prefix(contour: str, year: int) -> str:
    return f"{_NUMBER_PREFIX[contour]}-{year}-"


def calc_available(contour: str) -> bool:
    return contour in _CALC_CONTOURS


def ensure_calc_available(contour: str) -> None:
    """Расчёт и запросы на расчёт — только в контуре с методикой (в УК её пока нет)."""
    if not calc_available(contour):
        raise AppError(409, "Методика расчёта УК не загружена")
