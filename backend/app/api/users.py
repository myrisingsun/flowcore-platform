"""Управление пользователями (спринт 32, ADR-22): только администратор сервиса
(users.is_admin), вне контура. Ответы содержат ФИО — no-store (NO_STORE_PREFIXES)."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_service_admin
from app.core.contours import ContourCode
from app.db.models import User
from app.db.session import get_session
from app.services import users as service
from app.services.auth import LOGIN_MAX_LEN, LOGIN_PATTERN, MIN_PASSWORD_LEN

router = APIRouter(prefix="/admin/users", tags=["users"])

ContourRole = Literal["calc_user", "viewer"]
Password = Annotated[str, Field(min_length=MIN_PASSWORD_LEN, max_length=256)]
FullName = Annotated[str | None, Field(max_length=200)]


class UserAdminOut(BaseModel):
    id: uuid.UUID
    login: str
    full_name: str | None
    is_admin: bool
    is_active: bool
    roles: dict[ContourCode, ContourRole] = Field(
        description="Роль в контуре (calc_user — «Пользователь», viewer — «Гость»); "
        "нет контура — нет доступа. У администратора сервиса пусто: ему доступны все контуры."
    )
    locked: bool = Field(description="Вход временно заблокирован после неудачных попыток")
    created_at: datetime


class UserCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    login: str = Field(
        min_length=1,
        max_length=LOGIN_MAX_LEN,
        pattern=LOGIN_PATTERN,
        description="Латиница, цифры и . _ @ -; уникален без учёта регистра (занят — 409)",
    )
    full_name: FullName = None
    password: Password
    is_admin: bool = False
    roles: dict[ContourCode, ContourRole | None] = Field(default_factory=dict)


class UserPatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: FullName = None
    is_admin: bool | None = None
    is_active: bool | None = None
    roles: dict[ContourCode, ContourRole | None] | None = Field(
        default=None,
        description="Роли в контурах: значение — выдать или сменить, null — снять доступ; "
        "контуры вне запроса не меняются. Для администратора сервиса не применяется.",
    )


class PasswordIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    password: Password


@router.get("", response_model=list[UserAdminOut])
async def list_users(
    include_inactive: Annotated[bool, Query()] = False,
    _: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, Any]]:
    """Пользователи сервиса (по логину); отключённые — с include_inactive=true."""
    return await service.list_users(session, include_inactive)


@router.post("", response_model=UserAdminOut, status_code=201)
async def create_user(
    body: UserCreateIn,
    actor: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Новый пользователь: логин занят — 409, пароль короче минимума — 422."""
    return await service.create_user(
        session,
        actor,
        body.login,
        body.full_name,
        body.password,
        body.is_admin,
        {str(k): v for k, v in body.roles.items()},
    )


@router.patch("/{user_id}", response_model=UserAdminOut)
async def update_user(
    user_id: uuid.UUID,
    body: UserPatchIn,
    actor: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> dict[str, Any]:
    """Изменение ФИО, флага администратора, ролей, включение и отключение. Нельзя отключить
    себя, снять флаг с себя, отключить или разжаловать последнего активного администратора —
    409."""
    changes = {
        k: v
        for k, v in body.model_dump(exclude_unset=True).items()
        if v is not None or k == "full_name"
    }
    return await service.update_user(session, actor, user_id, changes)


@router.post("/{user_id}/password", status_code=204)
async def reset_password(
    user_id: uuid.UUID,
    body: PasswordIn,
    actor: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Новый пароль: блокировка входа снимается, прежние сессии пользователя завершаются.
    Свой пароль так не сбрасывается — 409 «Свой пароль меняется в профиле: «Сменить
    пароль»» (POST /auth/password с вводом текущего)."""
    await service.reset_password(session, actor, user_id, body.password)


@router.delete("/{user_id}", status_code=204)
async def deactivate_user(
    user_id: uuid.UUID,
    actor: User = Depends(require_service_admin),
    session: AsyncSession = Depends(get_session),
) -> None:
    """Отключение: вход и текущие сессии блокируются сразу, история сохраняется; включить
    обратно — PATCH is_active=true."""
    await service.deactivate(session, actor, user_id)
