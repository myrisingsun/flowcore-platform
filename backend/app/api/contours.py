from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import ContourRoleOut
from app.api.deps import get_current_user
from app.db.models import User
from app.db.session import get_session
from app.services.auth import user_contours

router = APIRouter(tags=["contours"])


@router.get("/contours", response_model=list[ContourRoleOut])
async def contours(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
) -> list[dict[str, Any]]:
    """Контуры, доступные пользователю, с его ролью в каждом (порядок — по sort)."""
    return await user_contours(session, user)
