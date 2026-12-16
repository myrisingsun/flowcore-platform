"""Демо-основа (S49): вымышленные ФИО, нейтральный seed, детерминированные книги."""

# ruff: noqa: S311 — зерно демо-набора, не криптография

import json
import re
from pathlib import Path
from random import Random
from typing import Any

from openpyxl import load_workbook

from app.demo import SEED
from app.demo.mc import DIRECTION, mc_org_xlsx
from app.demo.names import people
from app.demo.org import developer_org_xlsx, position_labels
from app.demo.processes import developer_processes_xlsx
from app.demo.seed import neutral_seed
from app.domain.reference import make_key
from app.services.org_import import SHEET, TEMPLATE_TITLES
from app.services.params import seed_dir
from tests.support.public_scan import deny_or_skip


def test_people_unique_and_fictional() -> None:
    got = people(Random(SEED), 300)
    assert len({p.fio for p in got}) == 300
    assert not any(p.fio.startswith("Синт-") for p in got)
    for p in got:
        assert re.fullmatch(r"demo-\d{3}@example\.invalid", p.email)
        assert re.fullmatch(r"\+7 000 000-\d{2}-\d{2}", p.phone)
    assert people(Random(SEED), 300) == got


def test_neutral_seed_structure(tmp_path: Path) -> None:
    src = seed_dir()
    out = neutral_seed(src, tmp_path)
    assert out == tmp_path
    text = (tmp_path / "positions.json").read_text(encoding="utf-8")
    positions = json.loads(text)["positions"]
    original = json.loads((src / "positions.json").read_text("utf-8"))["positions"]
    assert len(positions) == len(original)
    for p in positions:
        assert p["key"] == make_key(p["department"], p["block"], p["position"])
    for name in ("drivers.json", "params.json"):
        assert (tmp_path / name).read_bytes() == (src / name).read_bytes()


def _cells(data: bytes) -> dict[str, list[list[Any]]]:
    import io

    wb = load_workbook(io.BytesIO(data))
    return {ws.title: [list(r) for r in ws.iter_rows(values_only=True)] for ws in wb}


def test_builders_are_deterministic(tmp_path: Path) -> None:
    neutral_seed(seed_dir(), tmp_path)
    positions = json.loads((tmp_path / "positions.json").read_text("utf-8"))["positions"]
    assert _cells(developer_org_xlsx(Random(SEED), positions)) == _cells(
        developer_org_xlsx(Random(SEED), positions)
    )
    labels = position_labels(positions)
    first = _cells(developer_processes_xlsx(labels))
    assert first == _cells(developer_processes_xlsx(labels))
    assert {"Бизнес-процессы", "Входы и выходы", "Контрольные точки", "Условия"} <= set(first)
    rows = first["Бизнес-процессы"][1:]
    assert len(rows) >= 40
    assert sum(1 for r in rows if r[6]) * 2 >= len(rows)  # менеджер — не меньше чем у половины


def _org_rows(data: bytes) -> list[dict[str, Any]]:
    head, *rows = _cells(data)[SHEET]
    return [dict(zip(head, row, strict=True)) for row in rows]


def test_org_manager_is_never_self(tmp_path: Path) -> None:
    """Ни один сотрудник демо-оргструктур не руководитель сам себе; руководители служб УК
    подчиняются генеральному директору. Сравнения — счётчиками: ФИО не в выводе теста."""
    neutral_seed(seed_dir(), tmp_path)
    positions = json.loads((tmp_path / "positions.json").read_text("utf-8"))["positions"]
    fio, manager = TEMPLATE_TITLES["fio"], TEMPLATE_TITLES["manager"]
    dept, position = TEMPLATE_TITLES["department"], TEMPLATE_TITLES["position"]
    books = {
        "developer": _org_rows(developer_org_xlsx(Random(SEED), positions)),
        "mc": _org_rows(mc_org_xlsx(Random(SEED + 1))),
    }
    for name, rows in books.items():
        assert sum(1 for r in rows if r[fio] and r[manager] == r[fio]) == 0, name

    mc = books["mc"]
    chief = next(r[fio] for r in mc if r[position] == "Генеральный директор")
    heads: dict[str, dict[str, Any]] = {}
    for r in mc:
        heads.setdefault(r[dept], r)  # первая строка службы — её руководитель
    others = [r for d, r in heads.items() if d != DIRECTION]
    assert len(others) == 5
    assert sum(1 for r in others if r[fio] and r[manager] == chief) == len(others)


def test_requests_json_matches_golden_params() -> None:
    from app.demo.requests import REQUESTS_FILE
    from tests.golden.loader import GOLDEN_DIR

    items = json.loads(REQUESTS_FILE.read_text(encoding="utf-8"))
    cases = sorted(GOLDEN_DIR.glob("case_0[123]_*.json"))
    assert len(items) == len(cases) == 3
    for item, case in zip(items, cases, strict=True):
        golden = json.loads(case.read_text(encoding="utf-8"))
        assert item["params"] == golden["object_params"]


def test_neutral_seed_has_no_brand(tmp_path: Path) -> None:
    brand = deny_or_skip()
    neutral_seed(seed_dir(), tmp_path)
    assert not brand.search((tmp_path / "positions.json").read_text(encoding="utf-8"))


def test_requests_json_has_no_brand() -> None:
    from app.demo.requests import REQUESTS_FILE

    brand = deny_or_skip()
    assert not brand.search(REQUESTS_FILE.read_text(encoding="utf-8"))
