from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour
from app.api.requests import xlsx_response
from app.api.schemas import (
    ItMaturityOut,
    ItMethodologyOut,
    MaturityLevelOut,
    MaturityProcessesOut,
)
from app.db.session import get_session
from app.services import export, it_maturity, maturity

router = APIRouter(prefix="/maturity", tags=["maturity"])

PARENT_DOC = "№ процесса для проваливания; без него — оси по процессам 1-го уровня (1.1 … 3.8)"


def _parent(
    parent: str | None = Query(default=None, max_length=50, description=PARENT_DOC),
) -> str | None:
    return (parent or "").strip() or None


@router.get("/levels", response_model=list[MaturityLevelOut])
async def levels(_: str = Depends(current_contour)) -> list[dict[str, Any]]:
    """Шкала CMMI 0–5 с названиями."""
    return maturity.levels_out()


@router.get("/processes", response_model=MaturityProcessesOut)
async def maturity_processes(
    parent: str | None = Depends(_parent),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Оси паутинки зрелости.

    Поддерево оси — сама ось и все процессы перечня с номером «<ось>.…».
    avg — среднее текущих уровней только оценённых процессов поддерева (сама ось — тоже,
    если оценена), до 0,01 (ROUND_HALF_UP); нет оценок — null. assessed/total — оценено /
    всего в поддереве. overall — то же по объединению поддеревьев осей плюс сам parent.
    """
    return await maturity.axes(session, contour, parent)


@router.get("/processes/export/xlsx", response_class=Response)
async def export_maturity(
    parent: str | None = Depends(_parent),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    return xlsx_response(await export.maturity_workbook(session, contour, parent))


@router.get("/it/levels", response_model=ItMethodologyOut)
async def it_levels(_: str = Depends(current_contour)) -> dict[str, Any]:
    """Методология оценки ИТ-зрелости: шкала автоматизации 1–5 с критериями по уровням
    и зоны (1–2 «Недостаточно», 3–4 «Эффективно», 5 «Избыточно»)."""
    return it_maturity.levels_out()


@router.get("/it", response_model=ItMaturityOut)
async def maturity_it(
    parent: str | None = Depends(_parent),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Оси паутинки ИТ-зрелости — те же правила, что у /maturity/processes, по текущим
    оценкам автоматизации 1–5. systems_top — до 5 систем, выбранных в наибольшем числе
    процессов поддерева оси (равные — по наименованию). overall.zones — число процессов
    области по зонам текущей оценки (low 1–2, ok 3–4, high 5, unassessed — без оценки)."""
    return await it_maturity.axes(session, contour, parent)


@router.get("/it/export/xlsx", response_class=Response)
async def export_maturity_it(
    parent: str | None = Depends(_parent),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> Response:
    """Листы «Оси» (как /maturity/it), «Процессы» (номер, название, оценка, зона, системы,
    комментарий) по области паутинки и «Методология» (уровни 1–5 × критерии, зоны)."""
    return xlsx_response(await export.it_maturity_workbook(session, contour, parent))
