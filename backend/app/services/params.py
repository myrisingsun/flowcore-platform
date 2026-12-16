import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from app.core.config import get_settings

IMAGE_SEED = Path("/app/seed")
REPO_SEED = Path(__file__).resolve().parents[3] / "docs" / "seed"


def seed_dir() -> Path:
    """SEED_DIR из окружения; иначе /app/seed (образ), иначе docs/seed (локально)."""
    configured = get_settings().SEED_DIR
    if configured:
        return Path(configured)
    return IMAGE_SEED if IMAGE_SEED.is_dir() else REPO_SEED


@lru_cache
def _load(path: Path) -> dict[str, Any]:
    with (path / "params.json").open(encoding="utf-8") as f:
        return json.load(f)  # type: ignore[no-any-return]


def params_schema() -> dict[str, Any]:
    return _load(seed_dir())
