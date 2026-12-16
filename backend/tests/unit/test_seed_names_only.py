"""Seed и эталоны отличаются от версии до обезличивания только строками-названиями: структура,
ключи и числа те же; запрещённых названий нет (список — `.private/denylist.txt`).

Сравнение идёт с коммитом закрытой истории (`BASE`); в снимке без истории тест пропускается."""

import hashlib
import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from tests.support.public_scan import deny_or_skip

REPO = Path(__file__).resolve().parents[3]
BASE = "e329209"  # последний коммит до обезличивания
FILES = sorted(
    p.relative_to(REPO).as_posix()
    for pattern in ("docs/seed/*.json", "docs/tests/golden/*.json")
    for p in REPO.glob(pattern)
)


def _masked(value: Any) -> Any:
    """Структура и все нестроковые значения; строковые листья (названия) — маска."""
    if isinstance(value, str):
        return "<str>"
    if isinstance(value, list):
        return [_masked(v) for v in value]
    if isinstance(value, dict):
        return {k: _masked(v) for k, v in value.items()}
    return value


def _before(rel: str) -> Any:
    try:
        raw = subprocess.run(  # noqa: S603
            ["git", "-C", str(REPO), "show", f"{BASE}:{rel}"],  # noqa: S607
            check=True,
            capture_output=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        pytest.skip("нет истории git до обезличивания")
    return json.loads(raw)


def test_files_found() -> None:
    assert len(FILES) >= 6


@pytest.mark.parametrize("rel", FILES)
def test_numbers_unchanged(rel: str) -> None:
    now = json.loads((REPO / rel).read_text(encoding="utf-8"))
    assert _masked(now) == _masked(_before(rel))


@pytest.mark.parametrize("rel", FILES)
def test_no_brand_in_seed(rel: str) -> None:
    brand = deny_or_skip()
    assert not brand.search((REPO / rel).read_text(encoding="utf-8"))


# sha256 отсортированных ключей должностей Застройщика, снятый до обезличивания (e329209):
# ключи демо-данных на стендах не меняются
DEMO_KEYS_SHA256 = (
    "b627d05cedba586b59f6c1e3455dff36f3d92b3d11c6124f99683f45ae7e5eb9"  # gitleaks:allow
)


def test_demo_position_keys_frozen(tmp_path: Path) -> None:
    from app.demo.seed import neutral_seed
    from app.services.params import seed_dir

    neutral_seed(seed_dir(), tmp_path)
    positions = json.loads((tmp_path / "positions.json").read_text("utf-8"))["positions"]
    keys = sorted(p["key"] for p in positions)
    assert len(keys) == 218
    assert hashlib.sha256("\n".join(keys).encode()).hexdigest() == DEMO_KEYS_SHA256
