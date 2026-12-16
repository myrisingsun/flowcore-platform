"""Общий помощник тестов: загрузка `tools/public_scan.py` по пути и списка запрещённого."""

import importlib.util
import re
import sys
from pathlib import Path
from types import ModuleType

import pytest

REPO = Path(__file__).resolve().parents[3]
SCAN = REPO / "tools" / "public_scan.py"
DENYLIST = REPO / ".private" / "denylist.txt"


def load_scanner() -> ModuleType:
    """Модуль `tools/public_scan.py` (`tools/` не пакет и не в sys.path)."""
    name = "public_scan"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, SCAN)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def deny_or_skip() -> re.Pattern[str]:
    """Шаблон запрещённого из `.private/denylist.txt`; без файла проверка пропускается."""
    if not DENYLIST.is_file():
        pytest.skip("нет .private/denylist.txt")
    return load_scanner().load_deny(DENYLIST)


def deny_or_none() -> re.Pattern[str] | None:
    """Шаблон запрещённого из `.private/denylist.txt` или None без файла (тест не пропускается)."""
    if not DENYLIST.is_file():
        return None
    return load_scanner().load_deny(DENYLIST)
