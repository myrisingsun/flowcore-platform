from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit
from app.api.schemas import (
    BulkResult,
    BusinessUnitNode,
    PositionBulkPatch,
    PositionDetail,
    PositionListItem,
    PositionPatch,
)
from app.db.models import User
from app.db.session import get_session
from app.services import reference

router = APIRouter(tags=["structure"])
admin = require_edit()


@router.get("/structure/tree", response_model=list[BusinessUnitNode])
async def tree(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    return await reference.structure_tree(session, contour)


@router.get("/positions", response_model=list[PositionListItem])
async def positions(
    needs_driver: bool = False,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    return await reference.list_positions(session, contour, needs_driver)


# bulk объявлен до {key:path}, иначе «bulk» будет принят за ключ
@router.patch("/positions/bulk", response_model=BulkResult)
async def bulk_patch(
    body: PositionBulkPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, int]:
    return await reference.bulk_patch_positions(
        session, user, contour, body.keys, body.fields.model_dump(exclude_unset=True)
    )


@router.get("/positions/{key:path}", response_model=PositionDetail)
async def get_position(
    key: str, contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    return await reference.position_detail(session, contour, key)


@router.patch("/positions/{key:path}", response_model=PositionDetail)
async def patch_position(
    key: str,
    body: PositionPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    await reference.patch_position(session, user, contour, key, body.model_dump(exclude_unset=True))
    return await reference.position_detail(session, contour, key)
