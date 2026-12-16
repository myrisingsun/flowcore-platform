import uuid
from typing import Any

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.config import get_settings
from app.core.security import COOKIE_NAME, TOKEN_TTL, create_access_token
from app.db.models import User
from app.db.session import get_session
from app.services import auth as auth_service
from app.services import service_settings as settings_service
from app.services import users as users_service

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    login: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=256)


class ContourRoleOut(BaseModel):
    code: str
    name: str
    short_name: str
    org_name: str | None
    role: str


class UserOut(BaseModel):
    id: uuid.UUID
    login: str
    full_name: str | None
    role: str | None = Field(
        description="Устарело: роль в контуре по умолчанию (первом из contours). "
        "Используйте contours[].role.",
        json_schema_extra={"deprecated": True},
    )
    contours: list[ContourRoleOut]
    is_admin: bool = Field(
        description="Администратор сервиса: все контуры и управление пользователями (ADR-22)"
    )
    service_name: str


class PasswordChangeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=auth_service.MIN_PASSWORD_LEN, max_length=256)


async def user_out(session: AsyncSession, user: User) -> dict[str, Any]:
    contours = await auth_service.user_contours(session, user)
    return {
        "id": user.id,
        "login": user.login,
        "full_name": user.full_name,
        "role": contours[0]["role"] if contours else None,
        "contours": contours,
        "is_admin": user.is_admin,
        "service_name": (await settings_service.get_texts(session)).service_name,
    }


def _set_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        COOKIE_NAME,
        token,
        max_age=int(TOKEN_TTL.total_seconds()),
        httponly=True,
        secure=get_settings().COOKIE_SECURE,
        samesite="strict",
        path="/",
    )


def _issue(response: Response, user: User, role: str | None) -> None:
    token = create_access_token(
        str(user.id), role or "", get_settings().SECRET_KEY, user.session_version
    )
    _set_cookie(response, token)


async def set_session_cookie(response: Response, session: AsyncSession, user: User) -> None:
    """Новая cookie сессии с текущим session_version — после смены своего пароля (ADR-22)."""
    out = await user_out(session, user)
    _issue(response, user, out["role"])


@router.post("/login", response_model=UserOut)
async def login(
    body: LoginRequest, response: Response, session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    user = await auth_service.authenticate(session, body.login, body.password)
    out = await user_out(session, user)
    _issue(response, user, out["role"])
    return out


@router.post("/logout", status_code=204)
async def logout(response: Response) -> None:
    response.delete_cookie(
        COOKIE_NAME,
        httponly=True,
        secure=get_settings().COOKIE_SECURE,
        samesite="strict",
        path="/",
    )


@router.get("/me", response_model=UserOut)
async def me(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
) -> dict[str, Any]:
    return await user_out(session, user)


@router.post("/password", status_code=204)
async def change_password(
    body: PasswordChangeIn,
    response: Response,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Смена своего пароля с проверкой текущего (неверный — 400). Прежние сессии завершаются,
    текущая продолжается с новой cookie."""
    changed = await users_service.change_own_password(
        session, user.id, body.current_password, body.new_password
    )
    await set_session_cookie(response, session, changed)
