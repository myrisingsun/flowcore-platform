"""Этапы и гейты демо-набора (спринт 56, ADR-45): обе организации заполнены, и все четыре
проверки «Проверка модели» пусты. Правила — те же, что у раздела «Процессная модель»."""

from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import ProcessModelOut
from app.db.models import User
from app.demo.fill import fill_demo
from app.demo.seed import load_neutral_seed
from tests.api.test_processes import API, login

Checks = dict[str, list[Any]]


def stage_checks(model: dict[str, Any], numbers: list[str]) -> Checks:
    """Проверки этапов без учёта сценария:
    no_stage — процесс ниже типа (в номере есть точка) без интервалов этапов;
    no_source — артефакт гейта без процесса-источника или с источником, которого нет в перечне;
    late_source — самый ранний интервал источника начинается позже этапа гейта (источник без
    этапов не проверяется — он уже в no_stage);
    back_flow — передача между процессами с этапами, у которой все интервалы получателя
    заканчиваются раньше начала самого раннего интервала источника."""
    position = {s["id"]: s["number"] for s in model["stages"]}
    spans = {
        p["process_number"]: [
            (position[i["from_stage_id"]], position[i["to_stage_id"]]) for i in p["intervals"]
        ]
        for p in model["process_stages"]
        if not p["process_missing"]
    }
    start = {n: min(a for a, _ in items) for n, items in spans.items()}
    end = {n: max(b for _, b in items) for n, items in spans.items()}
    out: Checks = {"no_stage": [n for n in numbers if "." in n and n not in spans]}
    out["no_source"], out["late_source"] = [], []
    for gate in model["gates"]:
        for a in gate["artifacts"]:
            source = a["source_number"]
            if source is None or a["source_missing"]:
                out["no_source"].append(a["id"])
            elif start.get(source, 0) > position[gate["stage_id"]]:
                out["late_source"].append((gate["code"], source))
    out["back_flow"] = [
        (f["source_number"], f["target_number"])
        for f in model["flows"]
        if f["source_number"] in start
        and f["target_number"] in end
        and end[f["target_number"]] < start[f["source_number"]]
    ]
    return out


@pytest.fixture
async def filled(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    await load_neutral_seed(db)
    admin = (await db.execute(select(User).where(User.login == users["admin"]))).scalar_one()
    await fill_demo(db, admin)
    await login(client, "admin")


async def read(client: httpx.AsyncClient, contour: str) -> tuple[dict[str, Any], list[str]]:
    headers = {"X-Contour": contour}
    r = await client.get(f"{API}/process-model", headers=headers)
    assert r.status_code == 200, r.text
    listed = (await client.get(f"{API}/processes", headers=headers)).json()
    return ProcessModelOut.model_validate(r.json()).model_dump(), [p["number"] for p in listed]


async def test_demo_checks_are_empty(client: httpx.AsyncClient, filled: None) -> None:
    for contour, stages, gates in (("developer", 8, 8), ("mc", 4, 3)):
        model, numbers = await read(client, contour)
        assert (len(model["stages"]), len(model["gates"])) == (stages, gates)
        assert all(g["artifacts"] and g["decided_by"] for g in model["gates"])
        assert stage_checks(model, numbers) == {
            "no_stage": [],
            "no_source": [],
            "late_source": [],
            "back_flow": [],
        }, contour
        assert any(len(p["intervals"]) > 1 for p in model["process_stages"]), contour


async def test_demo_conditions_change_mandatory_count(
    client: httpx.AsyncClient, filled: None
) -> None:
    """У гейта «Старт строительства» число обязательных артефактов зависит от условия
    «Финансирование» (нужно спринту 59)."""
    model, _ = await read(client, "developer")
    [gate] = [g for g in model["gates"] if g["code"] == "G4"]
    [financing] = [c for c in model["conditions"] if c["name"] == "Финансирование"]
    value = {v["name"]: v["id"] for v in financing["values"]}

    def mandatory(chosen: int) -> int:
        return sum(
            not a["condition_value_ids"] or chosen in a["condition_value_ids"]
            for a in gate["artifacts"]
        )

    assert (mandatory(value["Проектное"]), mandatory(value["Собственное"])) == (3, 2)


async def test_checks_find_problems(client: httpx.AsyncClient, filled: None) -> None:
    """Правила не пусты сами по себе: испорченные данные находятся."""
    model, numbers = await read(client, "developer")
    position = {s["number"]: s["id"] for s in model["stages"]}

    def move(number: str, *pairs: tuple[int, int]) -> None:
        [row] = [p for p in model["process_stages"] if p["process_number"] == number]
        row["intervals"] = [
            {"from_stage_id": position[a], "to_stage_id": position[b]} for a, b in pairs
        ]

    move("1.1.1", (3, 3))  # источник G1; передаёт 1.1.2 (этапы 1–2)
    model["gates"][0]["artifacts"][1]["source_number"] = None
    model["process_stages"] = [p for p in model["process_stages"] if p["process_number"] != "7.1"]
    found = stage_checks(model, numbers)
    assert found["no_stage"] == ["7.1"] and len(found["no_source"]) == 1
    assert found["late_source"] == [("G1", "1.1.1")]
    assert found["back_flow"] == [("1.1.1", "1.1.2")]
    move("1.1.2", (1, 2), (4, 4))  # поздний повтор получателя снимает проблему
    assert stage_checks(model, numbers)["back_flow"] == []
