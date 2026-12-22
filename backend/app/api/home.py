from typing import Any

from fastapi import APIRouter, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ContourAccess, contour_access
from app.api.home_schemas import HomeSummaryOut, ReadinessOut
from app.api.risk.risks import slice_filters
from app.db.session import get_session
from app.services import home
from app.services import readiness as readiness_service

router = APIRouter(prefix="/home", tags=["home"])


@router.get("/summary", response_model=HomeSummaryOut)
async def summary(
    response: Response,
    access: ContourAccess = Depends(contour_access),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Главная контура (спринт 23): сжатые показатели разделов одним ответом — любая роль
    контура. requests — только в контуре с методикой расчёта (developer); risks — в контурах
    модуля рисков (как маршруты /risk/*), иначе null. Каждый блок — available
    (есть данные) и error (блок не собран, остальные — собраны). Без ФИО; no-store."""
    response.headers["Cache-Control"] = "no-store"
    return await home.summary(
        session,
        access.contour,
        access.role,
        access.user,
        slice_filters(),
    )


@router.get("/readiness", response_model=ReadinessOut)
async def readiness(
    response: Response,
    access: ContourAccess = Depends(contour_access),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Состояние заполнения контура (спринт 54): шаги по порядку — любая роль контура.
    Только счётчики, даты и коды незаданных параметров портфеля; no-store."""
    response.headers["Cache-Control"] = "no-store"
    return await readiness_service.readiness(session, access.contour)
