"""Общие помощники демо-загрузок."""

import json
import tempfile
from pathlib import Path
from typing import Any

from app.demo.seed import neutral_seed
from app.services.params import seed_dir


def neutral_positions() -> list[dict[str, Any]]:
    """Должности загруженного seed (нейтральной копии) — из него же строятся файлы."""

    with tempfile.TemporaryDirectory() as tmp:
        path = neutral_seed(seed_dir(), Path(tmp))
        data = json.loads((path / "positions.json").read_text(encoding="utf-8"))
    return data["positions"]  # type: ignore[no-any-return]


def check(step: str, **counts: int) -> None:
    """Загрузка с ошибками — RuntimeError с кодом шага и счётчиками, без значений ячеек."""
    bad = {k: v for k, v in counts.items() if v}
    if bad:
        raise RuntimeError(f"demo_{step}_failed: " + ", ".join(f"{k}={v}" for k, v in bad.items()))
