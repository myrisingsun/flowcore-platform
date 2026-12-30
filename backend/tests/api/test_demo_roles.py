"""Роли процессов демо-набора (спринт 57, ADR-46): у Застройщика ровно один процесс без
исполнителя, остальные проверки ролей пусты в обеих организациях. Правила — те же, что
у раздела «Процессная модель»."""

from typing import Any

import httpx

from tests.api.test_demo_stages import filled, read

__all__ = ["filled"]


def role_checks(model: dict[str, Any], numbers: list[str]) -> dict[str, list[Any]]:
    """Проверки ролей:
    no_executor — процесс ниже типа (в номере есть точка) без роли executor; владелец
    исполнителем не считается;
    position_missing — должность роли не в текущей оргструктуре (процессы перечня);
    owner_missing — владелец не найден в текущей оргструктуре."""
    listed = [p for p in model["process_roles"] if not p["process_missing"]]
    staffed = {
        p["process_number"] for p in listed if any(r["role"] == "executor" for r in p["roles"])
    }
    return {
        "no_executor": [n for n in numbers if "." in n and n not in staffed],
        "position_missing": [
            (p["process_number"], r["role"], r["position_key"])
            for p in listed
            for r in p["roles"]
            if not r["in_orgchart"]
        ],
        "owner_missing": [o["process_number"] for o in model["owners_missing"]],
    }


async def test_demo_role_checks(client: httpx.AsyncClient, filled: None) -> None:  # noqa: F811
    for contour, without in (("developer", ["7.1"]), ("mc", [])):
        model, numbers = await read(client, contour)
        assert role_checks(model, numbers) == {
            "no_executor": without,
            "position_missing": [],
            "owner_missing": [],
        }, contour
        roles = {r["role"] for p in model["process_roles"] for r in p["roles"]}
        assert roles == {"executor", "participant", "informed"}, contour
        # заполнены все процессы ниже типа
        assert len(model["process_roles"]) == len([n for n in numbers if "." in n]), contour


async def test_checks_find_problems(client: httpx.AsyncClient, filled: None) -> None:  # noqa: F811
    """Правила не пусты сами по себе: испорченные данные находятся."""
    model, numbers = await read(client, "developer")
    [row] = [p for p in model["process_roles"] if p["process_number"] == "1.1"]
    row["roles"] = [r for r in row["roles"] if r["role"] != "executor"]
    row["roles"][0]["in_orgchart"] = False
    model["owners_missing"] = [{"process_number": "2.1", "position_key": None, "label": None}]
    found = role_checks(model, numbers)
    assert found["no_executor"] == ["1.1", "7.1"] and len(found["position_missing"]) == 1
    assert found["owner_missing"] == ["2.1"]
