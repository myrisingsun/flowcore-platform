"""Полный демо-набор: оба контура."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import User
from app.demo.developer import fill_developer
from app.demo.mc import fill_mc


async def fill_demo(session: AsyncSession, user: User) -> None:
    """Заполняет контур Застройщика, затем контур УК. Нейтральный seed уже загружен."""
    await fill_developer(session, user)
    await fill_mc(session, user)
