import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from fastapi import Cookie, Depends, Header, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.contours import ContourCode
from app.core.errors import AppError
from app.core.rbac import EDIT_ROLES, Role, can_edit
from app.core.security import COOKIE_NAME, decode_access_token
from app.db.models import User
from app.db.session import get_session
from app.services.auth import user_contours


async def get_current_user(
    access_token: str | None = Cookie(default=None, alias=COOKIE_NAME),
    session: AsyncSession = Depends(get_session),
) -> User:
    if not access_token:
        raise AppError(401, "Требуется вход в систему")
    claims = decode_access_token(access_token, get_settings().SECRET_KEY)
    if claims is None:
        raise AppError(401, "Сессия недействительна или истекла")
    try:
        user_id = uuid.UUID(str(claims["sub"]))
    except ValueError:
        raise AppError(401, "Сессия недействительна или истекла") from None
    user = await session.get(User, user_id)
    if user is None or not user.is_active or not session_version_matches(claims, user):
        raise AppError(401, "Сессия недействительна или истекла")
    return user


def session_version_matches(claims: dict[str, object], user: User) -> bool:
    """Токен выпущен при текущем users.session_version (ADR-22): сброс и смена пароля
    и отключение увеличивают счётчик, прежние токены отклоняются. Токен без sv — 0."""
    sv = claims.get("sv", 0)
    return type(sv) is int and sv == user.session_version


@dataclass(frozen=True)
class ContourAccess:
    user: User
    contour: str
    role: str


async def contour_access(
    x_contour: ContourCode | None = Header(
        default=None,
        alias="X-Contour",
        description="Контур данных: developer — Застройщик, mc — Управляющая компания. "
        "Без заголовка — первый доступный пользователю контур.",
    ),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ContourAccess:
    """Текущий контур запроса и роль пользователя в нём (ADR-08)."""
    roles = await user_contours(session, user)
    if x_contour is None:
        if not roles:
            raise AppError(403, "Нет доступа к контуру")
        return ContourAccess(user, roles[0]["code"], roles[0]["role"])
    role = next((r["role"] for r in roles if r["code"] == x_contour), None)
    if role is None:
        raise AppError(403, "Нет доступа к контуру")
    return ContourAccess(user, x_contour, role)


async def current_contour(access: ContourAccess = Depends(contour_access)) -> str:
    """Код текущего контура; все чтения и записи сервисов фильтруются по нему."""
    return access.contour


def require_role(*roles: Role) -> Callable[..., Awaitable[User]]:
    """Роль проверяется в текущем контуре."""
    allowed = {r.value for r in roles}

    async def dependency(access: ContourAccess = Depends(contour_access)) -> User:
        if access.role not in allowed:
            raise AppError(403, "Недостаточно прав для выполнения операции")
        return access.user

    return dependency


def require_edit() -> Callable[..., Awaitable[User]]:
    """Правка данных текущего контура: admin и calc_user (ADR-22); viewer — только чтение."""
    return require_role(*EDIT_ROLES)


async def require_read(access: ContourAccess = Depends(contour_access)) -> User:
    """Чтение данных текущего контура: любая роль в контуре, включая «Гостя» (ADR-22).
    Ответы с ФИО и контактами сотрудников вне флагов органиграммы — только require_edit."""
    return access.user


async def require_edit_for_writes(
    request: Request, access: ContourAccess = Depends(contour_access)
) -> User:
    """Для роутера целиком: GET / HEAD — любая роль в контуре, остальные методы — admin
    и calc_user (ADR-22). Новый маршрут изменения без своей проверки не откроется гостю."""
    if request.method not in ("GET", "HEAD") and not can_edit(access.role):
        raise AppError(403, "Недостаточно прав для выполнения операции")
    return access.user


async def require_service_admin(user: User = Depends(get_current_user)) -> User:
    """Администратор сервиса (users.is_admin): управление пользователями, вне контура."""
    if not user.is_admin:
        raise AppError(403, "Недостаточно прав для выполнения операции")
    return user
