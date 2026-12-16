from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import BusinessUnit, Driver, Position, Setting, Subdivision
from app.services.seed import load_seed
from tests.conftest import SEED_DIR


async def _counts(db: AsyncSession) -> dict[str, int]:
    out = {}
    for model in (BusinessUnit, Subdivision, Position, Driver, Setting):
        out[model.__tablename__] = (
            await db.execute(select(func.count()).select_from(model))
        ).scalar_one()
    return out


async def test_load_seed_is_idempotent(db: AsyncSession) -> None:
    await load_seed(db, Path(SEED_DIR))
    first = await _counts(db)
    assert first["positions"] == 218
    assert first["drivers"] == 25
    assert first["settings"] == 9
    assert first["business_units"] == 7
    assert first["subdivisions"] == 37

    report = await load_seed(db, Path(SEED_DIR))
    assert await _counts(db) == first
    assert all(v == 0 for v in report.created.values())


async def test_seed_does_not_overwrite_edits(db: AsyncSession) -> None:
    await load_seed(db, Path(SEED_DIR))
    pos = (await db.execute(select(Position).limit(1))).scalar_one()
    pos.base_min = 99
    await db.commit()
    await load_seed(db, Path(SEED_DIR))
    await db.refresh(pos)
    assert pos.base_min == 99
