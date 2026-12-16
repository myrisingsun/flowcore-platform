from fastapi import Depends

from app.api.deps import ContourAccess, contour_access
from app.core.contours import RISK_CONTOURS
from app.core.errors import AppError


async def risk_module(access: ContourAccess = Depends(contour_access)) -> str:
    """Модуль рисков есть в контурах RISK_CONTOURS (ADR-09, ADR-39): в остальных маршруты
    отвечают 404. Проверяется после доступа к контуру (401/403) и до роли."""
    if access.contour not in RISK_CONTOURS:
        raise AppError(404, "Модуль рисков недоступен в этом контуре")
    return access.contour
