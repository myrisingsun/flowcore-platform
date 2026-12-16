from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import current_contour, require_edit
from app.api.schemas import DriverOut, DriverPatch, SettingOut, SettingPatch
from app.db.models import User
from app.db.session import get_session
from app.services import reference

router = APIRouter(tags=["dictionaries"])
admin = require_edit()


@router.get("/drivers", response_model=list[DriverOut])
async def drivers(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    return await reference.list_drivers(session, contour)


@router.get("/drivers/{code}", response_model=DriverOut)
async def get_driver(
    code: str,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return await reference.get_driver(session, contour, code)


@router.patch("/drivers/{code}", response_model=DriverOut)
async def patch_driver(
    code: str,
    body: DriverPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    await reference.patch_driver(session, user, contour, code, body.model_dump(exclude_unset=True))
    return await reference.get_driver(session, contour, code)


@router.get("/settings", response_model=list[SettingOut])
async def settings(
    contour: str = Depends(current_contour), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    return await reference.list_settings(session, contour)


@router.get("/settings/{code}", response_model=SettingOut)
async def get_setting(
    code: str,
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    return reference.setting_out(await reference.get_setting(session, contour, code))


@router.patch("/settings/{code}", response_model=SettingOut)
async def patch_setting(
    code: str,
    body: SettingPatch,
    user: User = Depends(admin),
    contour: str = Depends(current_contour),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    await reference.patch_setting(session, user, contour, code, body.model_dump(exclude_unset=True))
    return reference.setting_out(await reference.get_setting(session, contour, code))
