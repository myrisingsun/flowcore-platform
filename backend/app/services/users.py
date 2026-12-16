"""Управление пользователями (спринт 32, ADR-22): только администратор сервиса.

Администратор (users.is_admin) — все контуры, строк ролей нет; пользователю и гостю роль
выдаётся в каждом контуре отдельно (calc_user / viewer). Удаление — отключение
(is_active = false): история и авторство сохраняются. Нельзя отключить себя, снять флаг
администратора с себя, отключить или разжаловать последнего активного администратора (409).

ФИО (full_name) — ПДн: в change_log пишется только поле, без значений; в лог — только id
и действие. Пароль не пишется никуда, в change_log — «сброшен» / «изменён».
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.core.errors import AppError
from app.core.logging import get_logger
from app.core.security import hash_password, verify_password
from app.db.models import ChangeLog, User, UserContourRole
from app.services.auth import LOCK_DURATION, MAX_FAILED_ATTEMPTS

log = get_logger(__name__)

ENTITY = "user"
# change_log.contour обязателен, а учётные записи вне контура: записи — в developer,
# в журнал контура (/audit) сущность user не выводится
LOG_CONTOUR = DEVELOPER
PASSWORD_RESET = "сброшен"  # noqa: S105 — значение журнала, не пароль
PASSWORD_CHANGED = "изменён"  # noqa: S105

_NOT_FOUND = "Пользователь не найден"
_LOGIN_TAKEN = "Логин уже занят"
_SELF_DEACTIVATE = "Нельзя отключить свою учётную запись"
_SELF_DEMOTE = "Нельзя снять права администратора со своей учётной записи"
_LAST_ADMIN = "Нельзя отключить или лишить прав последнего активного администратора"
_BAD_CURRENT = "Текущий пароль указан неверно"
_SELF_RESET = "Свой пароль меняется в профиле: «Сменить пароль»"
_FORBIDDEN = "Недостаточно прав для выполнения операции"


def _flag(value: bool) -> str:
    return "true" if value else "false"


class _Journal:
    def __init__(self, session: AsyncSession, actor: User, target: uuid.UUID) -> None:
        self.session, self.actor, self.target = session, actor, target

    def add(self, field: str, old: str | None, new: str | None) -> None:
        self.session.add(
            ChangeLog(
                contour=LOG_CONTOUR,
                user_id=self.actor.id,
                entity=ENTITY,
                entity_key=str(self.target),
                field=field,
                old_value=old,
                new_value=new,
            )
        )


async def _roles(
    session: AsyncSession, user_ids: list[uuid.UUID]
) -> dict[uuid.UUID, dict[str, str]]:
    out: dict[uuid.UUID, dict[str, str]] = {u: {} for u in user_ids}
    rows = await session.execute(
        select(UserContourRole.user_id, UserContourRole.contour, UserContourRole.role).where(
            UserContourRole.user_id.in_(user_ids)
        )
    )
    for user_id, contour, role in rows.all():
        out[user_id][contour] = role
    return out


def _out(user: User, roles: dict[str, str], now: datetime) -> dict[str, Any]:
    return {
        "id": user.id,
        "login": user.login,
        "full_name": user.full_name,
        "is_admin": user.is_admin,
        "is_active": user.is_active,
        "roles": {} if user.is_admin else roles,
        "locked": user.locked_until is not None and user.locked_until > now,
        "created_at": user.created_at,
    }


async def list_users(session: AsyncSession, include_inactive: bool) -> list[dict[str, Any]]:
    query = select(User).order_by(User.login)
    if not include_inactive:
        query = query.where(User.is_active)
    users = list((await session.scalars(query)).all())
    roles = await _roles(session, [u.id for u in users])
    now = datetime.now(UTC)
    return [_out(u, roles[u.id], now) for u in users]


async def get_user(session: AsyncSession, user_id: uuid.UUID) -> dict[str, Any]:
    user = await _get(session, user_id)
    return _out(user, (await _roles(session, [user.id]))[user.id], datetime.now(UTC))


async def _get(session: AsyncSession, user_id: uuid.UUID, *, lock: bool = False) -> User:
    query = select(User).where(User.id == user_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    user = await session.scalar(query)
    if user is None:
        raise AppError(404, _NOT_FOUND)
    return user


async def _set_roles(
    session: AsyncSession, user: User, roles: dict[str, str | None], journal: _Journal
) -> None:
    """Роли в контурах из запроса: значение — выдать / сменить, null — снять доступ;
    контуры, которых нет в запросе, не меняются."""
    current = (await _roles(session, [user.id]))[user.id]
    for contour, role in sorted(roles.items()):
        old = current.get(contour)
        if old == role:
            continue
        if role is None:
            await session.execute(
                delete(UserContourRole).where(
                    UserContourRole.user_id == user.id, UserContourRole.contour == contour
                )
            )
        elif old is None:
            session.add(UserContourRole(user_id=user.id, contour=contour, role=role))
        else:
            await session.execute(
                update(UserContourRole)
                .where(UserContourRole.user_id == user.id, UserContourRole.contour == contour)
                .values(role=role)
            )
        journal.add(f"role:{contour}", old, role)


async def _clear_roles(session: AsyncSession, user: User, journal: _Journal) -> None:
    """Администратор сервиса — все контуры: строки ролей снимаются (с записью в журнал)."""
    current = (await _roles(session, [user.id]))[user.id]
    await _set_roles(session, user, dict.fromkeys(current), journal)


async def _lock_admins(session: AsyncSession) -> list[uuid.UUID]:
    """Активные администраторы под блокировкой строк (порядок — по id, до блокировки
    изменяемой записи): параллельные запросы не обойдут проверку последнего администратора."""
    ids = await session.scalars(
        select(User.id).where(User.is_admin, User.is_active).order_by(User.id).with_for_update()
    )
    return list(ids.all())


def _check_actor(admins: list[uuid.UUID], actor: User) -> None:
    """Повторная проверка под блокировкой (_lock_admins): действующий — всё ещё активный
    администратор, параллельный запрос мог его отключить или разжаловать (403)."""
    if actor.id not in admins:
        raise AppError(403, _FORBIDDEN)


async def _lock_actor(session: AsyncSession, actor: User) -> None:
    _check_actor(await _lock_admins(session), actor)


def _revoke_sessions(user: User) -> None:
    """Токены с прежним session_version (claim sv) недействительны (ADR-22)."""
    user.session_version += 1


async def create_user(
    session: AsyncSession,
    actor: User,
    login: str,
    full_name: str | None,
    password: str,
    is_admin: bool,
    roles: dict[str, str | None],
) -> dict[str, Any]:
    await _lock_actor(session, actor)
    taken = select(User.id).where(func.lower(User.login) == func.lower(login))
    if await session.scalar(taken) is not None:
        raise AppError(409, _LOGIN_TAKEN, title="Конфликт")
    user = User(
        login=login,
        full_name=full_name or None,
        password_hash=hash_password(password),
        is_admin=is_admin,
        is_active=True,
        failed_attempts=0,
    )
    session.add(user)
    try:
        await session.flush()
    except IntegrityError:
        await session.rollback()
        raise AppError(409, _LOGIN_TAKEN, title="Конфликт") from None
    journal = _Journal(session, actor, user.id)
    journal.add("created", None, None)
    if is_admin:
        journal.add("is_admin", None, _flag(True))
    else:
        await _set_roles(session, user, roles, journal)
    await session.commit()
    log.info("user_created", extra={"user_id": str(user.id), "actor_id": str(actor.id)})
    return await get_user(session, user.id)


async def update_user(
    session: AsyncSession, actor: User, user_id: uuid.UUID, changes: dict[str, Any]
) -> dict[str, Any]:
    """changes — только переданные поля: full_name, is_admin, is_active, roles."""
    admins = await _lock_admins(session)
    user = await _get(session, user_id, lock=True)
    journal = _Journal(session, actor, user.id)
    is_admin = changes.get("is_admin", user.is_admin)
    is_active = changes.get("is_active", user.is_active)
    if user.id == actor.id and not is_active:
        raise AppError(409, _SELF_DEACTIVATE, title="Конфликт")
    if user.id == actor.id and user.is_admin and not is_admin:
        raise AppError(409, _SELF_DEMOTE, title="Конфликт")
    if user.is_admin and user.is_active and not (is_admin and is_active):
        if not any(i != user.id for i in admins):
            raise AppError(409, _LAST_ADMIN, title="Конфликт")
    # после защит администраторов: в гонке взаимного разжалования проигравший получает 409
    # «последний администратор», а не 403
    _check_actor(admins, actor)

    if "full_name" in changes and (changes["full_name"] or None) != user.full_name:
        user.full_name = changes["full_name"] or None
        journal.add("full_name", None, None)  # ФИО — ПДн: только факт изменения
    if is_active != user.is_active:
        journal.add("is_active", _flag(user.is_active), _flag(is_active))
        user.is_active = is_active
        if not is_active:
            _revoke_sessions(user)  # отключение: прежние сессии не оживут после включения
    if is_admin != user.is_admin:
        journal.add("is_admin", _flag(user.is_admin), _flag(is_admin))
        user.is_admin = is_admin
    if user.is_admin:
        await _clear_roles(session, user, journal)
    elif changes.get("roles"):
        await _set_roles(session, user, changes["roles"], journal)
    await session.commit()
    log.info("user_updated", extra={"user_id": str(user.id), "actor_id": str(actor.id)})
    return await get_user(session, user.id)


async def deactivate(session: AsyncSession, actor: User, user_id: uuid.UUID) -> None:
    await update_user(session, actor, user_id, {"is_active": False})


async def reset_password(
    session: AsyncSession, actor: User, user_id: uuid.UUID, password: str
) -> User:
    """Новый пароль от администратора: блокировка снимается, прежние сессии недействительны.
    Свой пароль так не меняется (409): только в профиле с вводом текущего."""
    if user_id == actor.id:
        raise AppError(409, _SELF_RESET, title="Конфликт")
    await _lock_actor(session, actor)
    user = await _get(session, user_id, lock=True)
    user.password_hash = hash_password(password)
    _revoke_sessions(user)
    user.failed_attempts = 0
    user.locked_until = None
    _Journal(session, actor, user.id).add("password", None, PASSWORD_RESET)
    await session.commit()
    log.info("user_password_reset", extra={"user_id": str(user.id), "actor_id": str(actor.id)})
    return user


async def change_own_password(
    session: AsyncSession, user_id: uuid.UUID, current: str, new: str
) -> User:
    """Смена своего пароля с проверкой текущего. Неверный текущий — попытка входа:
    5 неудач подряд блокируют учётную запись на 15 минут, как при входе."""
    user = await _get(session, user_id, lock=True)
    now = datetime.now(UTC)
    if user.locked_until is not None:
        if user.locked_until > now:
            await session.rollback()
            raise AppError(
                423,
                "Учётная запись временно заблокирована из-за неудачных попыток входа. "
                "Повторите попытку через 15 минут.",
            )
        # блокировка истекла — счёт неудач заново, как при входе (authenticate)
        user.locked_until = None
        user.failed_attempts = 0
    if not verify_password(user.password_hash, current):
        user.failed_attempts += 1
        if user.failed_attempts >= MAX_FAILED_ATTEMPTS:
            user.locked_until = now + LOCK_DURATION
            log.warning("account_locked", extra={"user_id": str(user.id)})
        await session.commit()
        raise AppError(400, _BAD_CURRENT)
    user.password_hash = hash_password(new)
    _revoke_sessions(user)
    user.failed_attempts = 0
    user.locked_until = None
    _Journal(session, user, user.id).add("password", None, PASSWORD_CHANGED)
    await session.commit()
    log.info("user_password_changed", extra={"user_id": str(user.id)})
    return user
