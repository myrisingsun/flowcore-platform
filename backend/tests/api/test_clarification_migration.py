"""Миграция 0011: needs_clarification пересчитывается по владельцу/менеджеру (все контуры),
downgrade — по прежнему правилу (любое текстовое поле). Данные синтетические."""

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.api.test_it_migration import alembic

# (контур, №, наименование, владелец, менеджер, методолог, примечание)
ROWS = [
    ("developer", "1", "Процесс", None, None, None, None),
    ("developer", "2", "Процесс", None, None, "[уточнить] — методолог не выделен", None),
    ("developer", "3", "Процесс", "[уточнить]", None, None, None),
    ("mc", "4", "Процесс", None, "Синт-Менеджер [Уточнить]", None, None),
    ("mc", "5", "Процесс [уточнить]", None, None, None, None),
    ("mc", "6", "Процесс", None, None, None, "[расхождение с картой]"),
]


async def flags(db: AsyncSession) -> dict[str, bool]:
    r = await db.execute(text("SELECT number, needs_clarification FROM processes"))
    await db.commit()
    return dict(r.all())  # type: ignore[arg-type]


async def test_upgrade_downgrade_recalculates_flag(db: AsyncSession):
    try:
        alembic("downgrade", "0010")
        for contour, number, name, owner, manager, meth, note in ROWS:
            await db.execute(
                text(
                    "INSERT INTO processes (contour, number, depth, sort, name, owner, manager, "
                    "methodologist, note, needs_clarification) "
                    "VALUES (:c, :n, 1, :s, :name, :o, :m, :meth, :note, false)"
                ),
                {
                    "c": contour,
                    "n": number,
                    "s": int(number),
                    "name": name,
                    "o": owner,
                    "m": manager,
                    "meth": meth,
                    "note": note,
                },
            )
        await db.commit()

        alembic("upgrade", "0011")
        assert await flags(db) == {
            "1": False, "2": False, "3": True, "4": True, "5": False, "6": False,
        }  # fmt: skip

        alembic("downgrade", "0010")
        assert await flags(db) == {
            "1": False, "2": True, "3": True, "4": True, "5": True, "6": False,
        }  # fmt: skip
    finally:
        alembic("upgrade", "head")
