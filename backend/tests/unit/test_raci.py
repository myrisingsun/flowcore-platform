"""Матрица RACI (спринты 61, 64 и 65, ADR-48, ADR-49): общий с vitest набор
docs/tests/raci/cases.json."""

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from app.domain.raci import raci_matrix

DATA: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[3] / "docs/tests/raci/cases.json").read_text("utf-8")
)
INPUT: dict[str, Any] = DATA["input"]
CASES: list[dict[str, Any]] = DATA["cases"]
PARTICIPANT_CASES: list[dict[str, Any]] = DATA["participant_cases"]
STAGE_CASES: list[dict[str, Any]] = DATA["stage_cases"]
NO_GROUPS: dict[str, Any] = {"hidden_documents": 0, "groups": []}  # строки «Процессы»


def case_id(case: dict[str, Any]) -> str:
    scenario = "-".join(map(str, case["value_ids"])) or "all"
    return f"{case['level']}-{scenario}-{'empty' if case['show_empty'] else 'used'}"


def build(
    level: str,
    value_ids: list[int],
    show_empty: bool,
    participants: Sequence[str] = (),
    all_rows: bool = False,
    rows_mode: str = "processes",
    stage: int | str | None = None,
    **changed: Any,
) -> dict[str, Any]:
    data = {**INPUT, **changed}
    matrix = raci_matrix(
        blocks=data["structure"]["blocks"],
        processes=data["processes"],
        process_roles=data["process_roles"],
        stages=data["stages"],
        process_stages=data["process_stages"],
        gates=data["gates"],
        conditions=data["conditions"],
        process_conditions=data["process_conditions"],
        level=level,
        value_ids=value_ids,
        show_empty=show_empty,
        participants=participants,
        all_rows=all_rows,
        rows_mode=rows_mode,
        stage=stage,
    )
    # кортежи -> списки, как в JSON
    out: dict[str, Any] = json.loads(json.dumps(matrix.as_dict(), ensure_ascii=False))
    return out


@pytest.mark.parametrize("case", CASES, ids=case_id)
def test_shared_cases(case: dict[str, Any]) -> None:
    """Участники не выбраны: скрытых процессов и ненайденных участников нет."""
    expected = {**case["expected"], "hidden_rows": 0, "unknown": 0, **NO_GROUPS}
    assert build(case["level"], case["value_ids"], case["show_empty"]) == expected
    # «Показывать все процессы» без участников ничего не меняет
    assert build(case["level"], case["value_ids"], case["show_empty"], all_rows=True) == expected


@pytest.mark.parametrize("case", PARTICIPANT_CASES, ids=lambda c: c["name"])
def test_shared_participant_cases(case: dict[str, Any]) -> None:
    out = build(
        case["level"],
        case["value_ids"],
        case["show_empty"],
        case["participants"],
        case["all_rows"],
    )
    assert out == {**case["expected"], **NO_GROUPS}


@pytest.mark.parametrize("case", STAGE_CASES, ids=lambda c: c["name"])
def test_shared_stage_cases(case: dict[str, Any]) -> None:
    out = build(
        case["level"],
        case["value_ids"],
        case["show_empty"],
        case["participants"],
        case["all_rows"],
        case["rows_mode"],
        case["stage"],
        **case.get("input", {}),
    )
    assert out == case["expected"]


@pytest.mark.parametrize("value_ids", [[], [12], [12, 22], [11, 21]])
@pytest.mark.parametrize("level", ["block", "direction", "position"])
def test_groups_keep_rows_and_totals(level: str, value_ids: list[int]) -> None:
    """Этапы и гейты не меняют строк, букв и итогов; каждый процесс — в своих этапах."""
    plain = build(level, value_ids, True)
    for mode in ("stages", "gates"):
        out = build(level, value_ids, True, rows_mode=mode)
        assert {**out, "groups": []} == plain
        places: dict[str, list[int | None]] = {}
        for g in out["groups"]:
            for number in g["rows"]:
                places.setdefault(number, []).append(g["stage"])
        for r in out["rows"]:
            stages = [n for a, b in r["stages"] for n in range(a, b + 1)] or [None]
            assert places.pop(r["number"]) == stages
        assert not places


@pytest.mark.parametrize("level", ["block", "direction", "position"])
def test_all_blocks_equal_whole_structure(level: str) -> None:
    """Отмечены все блоки — те же столбцы, что без участников, а строки — только с ролями."""
    who = [f"b:{b['id']}" for b in reversed(INPUT["structure"]["blocks"])]
    whole, out = build(level, [], True), build(level, [], True, who, True)
    assert {**out, "hidden_rows": 0, "empty_columns": 0} == {**whole, "empty_columns": 0}
    assert out["hidden_rows"] == sum(not any(r["cells"]) for r in whole["rows"])


def test_separator_inside_block_name() -> None:
    """«|» в названии блока: строка узла сравнивается целиком, а не разбирается."""
    position = {"key": "Синт|А|Б|Синт-Д", "keys": [], "name": "Синт-Д", "employees": []}
    direction = {"id": "Б", "name": "Б", "positions": [position]}
    block = {"id": "Синт|А", "name": "Синт|А", "directions": [direction]}
    structure = {"blocks": [block]}
    for who, node in (
        ("b:Синт|А", ["Синт|А"]),
        ("d:Синт|А|Б", ["Синт|А", "Б"]),
        ("p:Синт|А|Б|Синт-Д", ["Синт|А", "Б", "Синт|А|Б|Синт-Д"]),
    ):
        out = build("block", [], False, [who], structure=structure)
        assert ([c["id"] for c in out["columns"]], out["unknown"]) == ([node], 0)
    assert build("block", [], False, ["b:Синт"], structure=structure)["unknown"] == 1


@pytest.mark.parametrize("value_ids", [[], [12], [12, 22], [11, 21]])
@pytest.mark.parametrize("level", ["block", "direction", "position"])
def test_every_process_has_owner_letter_or_mark(level: str, value_ids: list[int]) -> None:
    """Сумма A по столбцам и процессы без владельца в структуре дают число строк."""
    out = build(level, value_ids, False)
    marked = [r for r in out["rows"] if (r["mark"] or "").startswith("A")]
    assert sum(out["totals"]["A"]) + len(marked) == len(out["rows"])
    assert all(r["cells"].count("A") == (r not in marked) for r in out["rows"])


def test_no_structure_and_no_processes() -> None:
    out = build("position", [], True, structure={"blocks": []})
    assert (out["columns"], out["empty_columns"], len(out["rows"])) == ([], 0, 13)
    assert out["rows"][1]["mark"] == "A, R, C, I вне структуры"
    out = build("block", [], False, processes=[])
    assert (out["columns"], out["rows"], out["empty_columns"]) == ([], [], 3)
    out = build("block", [], True, processes=[])
    assert len(out["columns"]) == 3 and out["totals"]["A"] == [0, 0, 0]
