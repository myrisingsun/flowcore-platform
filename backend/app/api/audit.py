from datetime import date
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ContourAccess, contour_access
from app.api.schemas import AuditPage
from app.db.session import get_session
from app.services import reference

router = APIRouter(tags=["audit"])

# значения фильтра entity для всех ролей (публичный набор до спринта 29)
PublicEntity = Literal[
    "position", "driver", "setting", "process_maturity", "it_system", "process_it"
]


@router.get("/audit", response_model=AuditPage)
async def audit(
    entity: PublicEntity | None = None,
    date_from: Annotated[date | None, Query(alias="from")] = None,
    date_to: Annotated[date | None, Query(alias="to")] = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
    access: ContourAccess = Depends(contour_access),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Журнал изменений контура — все сущности для любой роли контура (ADR-22), включая
    юридические должности, форму ДИ и записи модуля рисков. Записи об учётных записях
    (entity user) в журнал контура не попадают."""
    return await reference.audit(session, access.contour, entity, date_from, date_to, limit, offset)
