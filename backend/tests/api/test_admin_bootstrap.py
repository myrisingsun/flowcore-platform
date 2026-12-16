from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models import User, UserContourRole
from app.services.auth import ensure_admin


def _settings(login: str | None, password: str | None) -> Settings:
    return Settings(
        DATABASE_URL="postgresql+asyncpg://x@localhost/x",
        SECRET_KEY="k" * 32,
        ADMIN_LOGIN=login,
        ADMIN_PASSWORD=password,
    )


async def test_ensure_admin_only_when_no_users(db: AsyncSession) -> None:
    assert await ensure_admin(db, _settings(None, None)) is False
    assert await ensure_admin(db, _settings("boss", "long-enough-pass")) is True
    assert await ensure_admin(db, _settings("boss2", "long-enough-pass")) is False
    count = (await db.execute(select(func.count()).select_from(User))).scalar_one()
    assert count == 1
    user = (await db.execute(select(User))).scalar_one()
    roles = (await db.execute(select(UserContourRole.contour, UserContourRole.role))).all()
    assert roles == []  # администратор сервиса (ADR-22): все контуры без строк ролей
    assert user.is_admin is True
    assert user.password_hash.startswith("$argon2id$")
