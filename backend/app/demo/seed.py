"""Копия seed для демо: ключи должностей пересчитаны make_key (S49)."""

import json
import shutil
import tempfile
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.contours import DEVELOPER
from app.domain.reference import make_key
from app.services.params import seed_dir
from app.services.seed import SeedReport, load_seed


def neutral_seed(src: Path, dst: Path) -> Path:
    """Копия seed в dst: drivers.json и params.json без изменений, в positions.json ключ
    пересчитан make_key (ключи демо-данных остаются прежними). Возвращает dst."""
    dst.mkdir(parents=True, exist_ok=True)
    for name in ("drivers.json", "params.json"):
        shutil.copyfile(src / name, dst / name)
    data = json.loads((src / "positions.json").read_text(encoding="utf-8"))
    for p in data["positions"]:
        p["key"] = make_key(p["department"], p["block"], p["position"])
    (dst / "positions.json").write_text(
        json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )
    return dst


async def load_neutral_seed(session: AsyncSession) -> SeedReport:
    """Seed с пересчитанными ключами — в контур Застройщика."""
    with tempfile.TemporaryDirectory() as tmp:
        return await load_seed(session, neutral_seed(seed_dir(), Path(tmp)), DEVELOPER)
