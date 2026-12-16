import re
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import Select, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.core.contours import DEVELOPER
from app.core.errors import AppError
from app.core.logging import get_logger
from app.core.rbac import Role
from app.core.security import hash_password, verify_password
from app.db.models import Contour, User, UserContourRole

MAX_FAILED_ATTEMPTS = 5
LOCK_DURATION = timedelta(minutes=15)
MIN_PASSWORD_LEN = 8
# логин (ADR-22): латиница, цифры и . _ @ -, до 100 символов — как в API /admin/users
LOGIN_PATTERN = r"^[A-Za-z0-9._@-]+$"
LOGIN_MAX_LEN = 100
_LOGIN_RE = re.compile(LOGIN_PATTERN)

log = get_logger(__name__)

_BAD_CREDENTIALS = "Неверный логин или пароль"


def _by_login(login: str) -> Select[User]:
    """Поиск по логину без учёта регистра — как уникальный индекс uq_users_login_lower."""
    return select(User).where(func.lower(User.login) == func.lower(login))


def check_login(login: str) -> None:
    """Логин для CLI: тот же формат, что в API; значение в ошибку не пишется."""
    if len(login) > LOGIN_MAX_LEN or not _LOGIN_RE.fullmatch(login):
        raise ValueError(
            f"Логин — латиница, цифры и символы . _ @ -, не длиннее {LOGIN_MAX_LEN} символов"
        )


def _locked_error(locked_until: datetime, now: datetime) -> AppError:
    seconds = max(1, int((locked_until - now).total_seconds()))
    return AppError(
        423,
        "Учётная запись временно заблокирована из-за неудачных попыток входа. "
        "Повторите попытку через 15 минут.",
        headers={"Retry-After": str(seconds)},
    )


async def authenticate(session: AsyncSession, login: str, password: str) -> User:
    now = datetime.now(UTC)
    user = (await session.execute(_by_login(login).with_for_update())).scalar_one_or_none()

    if user is None:
        verify_password(None, password)  # выравниваем время ответа
        raise AppError(401, _BAD_CREDENTIALS)

    if user.locked_until is not None:
        if user.locked_until > now:
            error = _locked_error(user.locked_until, now)
            await session.rollback()
            raise error
        user.locked_until = None
        user.failed_attempts = 0

    if not verify_password(user.password_hash, password):
        user.failed_attempts += 1
        if user.failed_attempts >= MAX_FAILED_ATTEMPTS:
            user.locked_until = now + LOCK_DURATION
            log.warning("account_locked", extra={"user_id": str(user.id)})
        await session.commit()
        raise AppError(401, _BAD_CREDENTIALS)

    if not user.is_active:
        await session.rollback()
        raise AppError(403, "Учётная запись отключена")

    user.failed_attempts = 0
    user.locked_until = None
    await session.commit()
    return user


async def create_user(
    session: AsyncSession,
    login: str,
    password: str,
    role: Role,
    full_name: str | None = None,
    contour: str = DEVELOPER,
) -> User:
    """Пользователь с ролью в одном контуре; роли в других контурах — grant_role.
    Роль admin — администратор сервиса (is_admin, все контуры, ADR-22), без строк ролей."""
    check_login(login)
    if len(password) < MIN_PASSWORD_LEN:
        raise ValueError(f"Пароль должен быть не короче {MIN_PASSWORD_LEN} символов")
    is_admin = role == Role.ADMIN
    user = User(
        login=login, full_name=full_name, password_hash=hash_password(password), is_admin=is_admin
    )
    session.add(user)
    await session.flush()
    if not is_admin:
        session.add(UserContourRole(user_id=user.id, contour=contour, role=role.value))
    await session.commit()
    return user


async def _user_by_login(session: AsyncSession, login: str) -> User:
    user = (await session.execute(_by_login(login))).scalar_one_or_none()
    if user is None:
        raise ValueError(f"Пользователь «{login}» не найден")
    return user


async def grant_role(session: AsyncSession, login: str, contour: str | None, role: Role) -> None:
    """Выдаёт или меняет роль пользователя в контуре. Роль admin — флаг администратора
    сервиса (все контуры, ADR-22): контур не нужен, строки ролей в контурах снимаются.
    Администратору сервиса роль в контуре не выдаётся — ошибка. Флаг администратора
    снимается только на экране «Пользователи» (защита последнего администратора)."""
    check_login(login)
    user = await _user_by_login(session, login)
    if role == Role.ADMIN:
        user.is_admin = True
        await session.execute(delete(UserContourRole).where(UserContourRole.user_id == user.id))
        await session.commit()
        return
    if user.is_admin:
        raise ValueError(
            f"Пользователь «{login}» — администратор сервиса: ему доступны все контуры, "
            "роль в контуре не выдаётся. Сначала снимите флаг администратора "
            "на экране «Пользователи»"
        )
    if contour is None:
        raise ValueError("Для роли в контуре укажите --contour")
    if await session.get(Contour, contour) is None:
        raise ValueError(f"Контур «{contour}» не найден")
    existing = await session.get(UserContourRole, (user.id, contour))
    if existing is None:
        session.add(UserContourRole(user_id=user.id, contour=contour, role=role.value))
    else:
        existing.role = role.value
    await session.commit()


async def revoke_role(session: AsyncSession, login: str, contour: str) -> bool:
    """Снимает роль в контуре; False — роли не было."""
    user = await _user_by_login(session, login)
    existing = await session.get(UserContourRole, (user.id, contour))
    if existing is None:
        return False
    await session.delete(existing)
    await session.commit()
    return True


async def user_contours(session: AsyncSession, user: User) -> list[dict[str, Any]]:
    """Доступные пользователю контуры в порядке sort: [{code, name, short_name, org_name, role}].
    Администратору сервиса — все контуры с ролью admin (ADR-22)."""
    if user.is_admin:
        rows = await session.execute(
            select(Contour.code, Contour.name, Contour.short_name, Contour.org_name).order_by(
                Contour.sort, Contour.code
            )
        )
        return [
            {"code": c, "name": n, "short_name": sn, "org_name": o, "role": Role.ADMIN.value}
            for c, n, sn, o in rows.all()
        ]
    roles = await session.execute(
        select(
            Contour.code, Contour.name, Contour.short_name, Contour.org_name, UserContourRole.role
        )
        .join(UserContourRole, UserContourRole.contour == Contour.code)
        .where(UserContourRole.user_id == user.id)
        .order_by(Contour.sort, Contour.code)
    )
    return [
        {"code": c, "name": n, "short_name": sn, "org_name": o, "role": r}
        for c, n, sn, o, r in roles.all()
    ]


async def ensure_admin(session: AsyncSession, settings: Settings) -> bool:
    """Создаёт администратора сервиса из ADMIN_LOGIN/ADMIN_PASSWORD, если пользователей нет
    (is_admin — все контуры, ADR-22)."""
    if not settings.ADMIN_LOGIN or not settings.ADMIN_PASSWORD:
        return False
    count = (await session.execute(select(func.count()).select_from(User))).scalar_one()
    if count:
        return False
    await create_user(session, settings.ADMIN_LOGIN, settings.ADMIN_PASSWORD, Role.ADMIN)
    log.info("admin_created")
    return True
