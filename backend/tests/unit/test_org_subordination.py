"""Административное и матричное подчинение должности (спринт 30, ADR-19) — чистая функция
над результатом build_orgchart без ФИО. Деревья собираются в тесте; данные синтетические."""

import copy
from typing import Any

import pytest

from app.core.errors import AppError
from app.domain.reference import EMPTY_BLOCK
from app.services.org_subordination import subordination

TOP, DEP_A, DEP_B = "Синт-Дирекция", "Синт-Деп А", "Синт-Деп Б"


def pos(dep: str, block: str, name: str, level: int | None, *more: str) -> dict[str, Any]:
    """Должность органиграммы; more — ключи строк, слитых в неё (после первого)."""
    key = f"{dep}|{block}|{name}"
    return {"key": key, "keys": [key, *more], "position": name, "level": level}


def blk(block_id: str, positions: list[dict[str, Any]], head: int = 0) -> dict[str, Any]:
    """Блок; head — индекс должности руководителя (строка с наименьшим уровнем)."""
    h = positions[head]
    return {
        "id": block_id,
        "name": block_id or EMPTY_BLOCK,
        "head": {
            "key": h["key"],
            "keys": list(h["keys"]),
            "position": h["position"],
            "level": h["level"],
            "vacant": False,
        },
        "positions": positions,
    }


def chart(
    *departments: tuple[str, list[dict[str, Any]]], matrix: list[dict[str, Any]] | None = None
) -> dict[str, Any]:
    return {
        "root": {"departments": [{"name": n, "blocks": b} for n, b in departments]},
        "matrix": matrix or [],
    }


def ref(dep: str, p: dict[str, Any], block: str) -> dict[str, Any]:
    return {
        "key": p["key"],
        "keys": p["keys"],
        "position": p["position"],
        "department": dep,
        "block": block or EMPTY_BLOCK,
    }


def run(c: dict[str, Any], p: dict[str, Any] | list[str]) -> dict[str, Any]:
    """subordination по ключам должности; результат кэшируется, поэтому chart не меняется."""
    before = copy.deepcopy(c)
    out = subordination(c, p if isinstance(p, list) else p["keys"])
    assert c == before
    return out


def admin_of(c: dict[str, Any], p: dict[str, Any]) -> tuple[str | None, str]:
    out = run(c, p)
    return (out["admin"]["key"] if out["admin"] else None), out["admin_rule"]


def test_position_reports_to_block_head() -> None:
    director = pos(DEP_A, "", "Синт-Директор", 1)
    chief = pos(DEP_A, "Синт-Блок 1", "Синт-Начальник", 2)
    spec = pos(DEP_A, "Синт-Блок 1", "Синт-Специалист", 3)
    intern = pos(DEP_A, "Синт-Блок 1", "Синт-Стажёр", None)
    c = chart((DEP_A, [blk("", [director]), blk("Синт-Блок 1", [spec, chief, intern], head=1)]))
    out = run(c, spec)
    assert out == {
        "admin": ref(DEP_A, chief, "Синт-Блок 1"),
        "admin_rule": "level",
        "matrix": [],
        "matrix_subordinates": [],
    }
    # уровень должности неизвестен — подчинение «по структуре»
    assert admin_of(c, intern) == (chief["key"], "structure")


def test_block_head_reports_to_department_head_leadership_wins_tie() -> None:
    chief1 = pos(DEP_A, "Синт-Блок 1", "Синт-Начальник 1", 1)
    director = pos(DEP_A, "", "Синт-Директор", 1)
    deputy = pos(DEP_A, "", "Синт-Заместитель", 2)
    chief2 = pos(DEP_A, "Синт-Блок 2", "Синт-Начальник 2", 2)
    c = chart(
        (
            DEP_A,
            [
                blk("Синт-Блок 1", [chief1]),
                blk("", [director, deputy]),
                blk("Синт-Блок 2", [chief2]),
            ],
        )
    )
    # ничья по «Уровню» — побеждает «Руководство департамента», хотя блок 1 раньше
    out = run(c, chief1)
    assert out["admin"] == ref(DEP_A, director, "")
    assert out["admin_rule"] == "structure"
    assert admin_of(c, chief2) == (director["key"], "level")
    assert admin_of(c, deputy) == (director["key"], "level")  # правило 1


def test_department_head_reports_to_company_top_strictly_lower_level() -> None:
    general = pos(TOP, "", "Синт-Генеральный", 0)
    general2 = pos(DEP_B, "", "Синт-Президент", 0)
    director_a = pos(DEP_A, "", "Синт-Директор А", 1)
    chief = pos(DEP_A, "Синт-Блок 1", "Синт-Начальник", 2)
    director_c = pos("Синт-Деп В", "", "Синт-Директор В", None)
    c = chart(
        (TOP, [blk("", [general])]),
        (DEP_A, [blk("Синт-Блок 1", [chief]), blk("", [director_a])]),
        (DEP_B, [blk("", [general2])]),
        ("Синт-Деп В", [blk("", [director_c])]),
    )
    # минимальный уровень по всем департаментам; при равенстве — первая по дереву
    out = run(c, director_a)
    assert out["admin"] == ref(TOP, general, "")
    assert out["admin_rule"] == "level"
    # уровень равен — не подчинение: только строго меньший «Уровень»
    assert admin_of(c, general) == (None, "root")
    assert admin_of(c, general2) == (None, "root")
    assert admin_of(c, chief) == (director_a["key"], "level")
    # уровень руководителя департамента неизвестен — больше любого известного
    assert admin_of(c, director_c) == (general["key"], "structure")


def test_equal_levels_give_structure_rule() -> None:
    lead = pos(DEP_A, "Синт-Блок 1", "Синт-Ведущий", 3)
    spec = pos(DEP_A, "Синт-Блок 1", "Синт-Специалист", 3)
    c = chart((DEP_A, [blk("Синт-Блок 1", [lead, spec])]))
    assert admin_of(c, spec) == (lead["key"], "structure")
    # уровень руководителя неизвестен — тоже «по структуре»
    nolevel = pos(DEP_B, "Синт-Блок 2", "Синт-Руководитель", None)
    worker = pos(DEP_B, "Синт-Блок 2", "Синт-Инженер", 4)
    c = chart((DEP_B, [blk("Синт-Блок 2", [nolevel, worker])]))
    assert admin_of(c, worker) == (nolevel["key"], "structure")


def test_department_without_leadership_block() -> None:
    general = pos(TOP, "", "Синт-Генеральный", 1)
    chief1 = pos(DEP_A, "Синт-Блок 1", "Синт-Начальник 1", 2)
    chief2 = pos(DEP_A, "Синт-Блок 2", "Синт-Начальник 2", 2)
    chief3 = pos(DEP_A, "Синт-Блок 3", "Синт-Начальник 3", None)
    c = chart(
        (TOP, [blk("", [general])]),
        (
            DEP_A,
            [
                blk("Синт-Блок 1", [chief1]),
                blk("Синт-Блок 2", [chief2]),
                blk("Синт-Блок 3", [chief3]),
            ],
        ),
    )
    # руководитель департамента — первый по порядку блоков при равных уровнях
    assert admin_of(c, chief2) == (chief1["key"], "structure")
    assert admin_of(c, chief3) == (chief1["key"], "structure")  # без уровня — в конце
    out = run(c, chief1)
    assert out["admin"] == ref(TOP, general, "")
    assert out["admin_rule"] == "level"


def test_never_self() -> None:
    only = pos(DEP_A, "", "Синт-Директор", 1)
    c = chart((DEP_A, [blk("", [only])]))
    out = run(c, only)
    assert out["admin"] is None and out["admin_rule"] == "root"
    # без уровня у должности — тоже нет руководителя
    alone = pos(DEP_B, "Синт-Блок", "Синт-Директор", None)
    assert admin_of(chart((DEP_B, [blk("Синт-Блок", [alone])])), alone) == (None, "root")


def test_merged_keys_resolve_one_position() -> None:
    """Пустой и буквальный «Руководство департамента» — одна должность под двумя ключами:
    любой из ключей даёт тот же ответ; ссылки на неё — со всеми ключами."""
    lit = f"{DEP_A}|{EMPTY_BLOCK}|Синт-Директор"
    director = pos(DEP_A, "", "Синт-Директор", 1)
    director["key"], director["keys"] = lit, [lit, director["key"]]
    helper = pos(DEP_A, "", "Синт-Помощник", 3)
    c = chart((DEP_A, [blk("", [director, helper])]))
    expected = run(c, director)
    assert expected["admin"] is None and expected["admin_rule"] == "root"
    for keys in ([lit], [director["keys"][1]], [director["keys"][1], "Синт-Нет|такого|ключа"]):
        assert run(c, keys) == expected, keys
    out = run(c, helper)
    assert out["admin"] == ref(DEP_A, director, "")
    assert out["admin"]["keys"] == [lit, f"{DEP_A}||Синт-Директор"]


def test_matrix_targets_and_subordinates() -> None:
    lit = f"{DEP_A}|{EMPTY_BLOCK}|Синт-Директор"
    director = pos(DEP_A, "", "Синт-Директор", 1)
    director["key"], director["keys"] = lit, [lit, director["key"]]
    eng = pos(DEP_A, "Синт-Блок 1", "Синт-Инженер", 2)
    analyst = pos(DEP_B, "Синт-Блок 2", "Синт-Аналитик", 3)
    d, e = ref(DEP_A, director, ""), ref(DEP_A, eng, "Синт-Блок 1")
    a = ref(DEP_B, analyst, "Синт-Блок 2")
    c = chart(
        (DEP_A, [blk("", [director]), blk("Синт-Блок 1", [eng])]),
        (DEP_B, [blk("Синт-Блок 2", [analyst])]),
        # у инженера две цели (конфликт строк в файле) — показываются обе
        matrix=[
            {"source": e, "target": d},
            {"source": e, "target": a},
            {"source": a, "target": d},
        ],
    )
    out = run(c, eng)
    assert out["matrix"] == [d, a] and out["matrix_subordinates"] == []
    out = run(c, [director["keys"][1]])  # второй ключ слитой должности
    assert out["matrix"] == [] and out["matrix_subordinates"] == [e, a]
    out = run(c, analyst)
    assert out["matrix"] == [d] and out["matrix_subordinates"] == [e]
    # ответ — копии: правка ответа не меняет кэшируемую органиграмму
    before = copy.deepcopy(c)
    out["matrix"][0]["keys"].append("x")
    assert c == before


def test_unknown_keys_404() -> None:
    c = chart((DEP_A, [blk("", [pos(DEP_A, "", "Синт-Директор", 1)])]))
    for keys in (["Синт-Нет|такого|ключа"], [""]):
        with pytest.raises(AppError) as err:
            subordination(c, keys)
        assert err.value.status == 404
        assert err.value.detail == "Должность не найдена в текущей оргструктуре"
