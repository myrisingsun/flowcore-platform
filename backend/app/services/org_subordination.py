"""Административное и матричное подчинение должности (спринт 30, ADR-19).

Чистая функция над результатом build_orgchart без ФИО: руководитель блока уже выбран там
(строка с наименьшим «Уровнем»), поэтому SQL выбора руководителя не дублируется. Результат
build_orgchart кэшируется и общий для запросов — он не изменяется, в ответ идут копии.
Подчинение — связь должностей, а не людей: ФИО в ответе нет.

Административное подчинение:
1. Должность, не руководитель своего блока, подчиняется руководителю блока.
2. Руководитель блока подчиняется руководителю департамента — руководителю блока этого
   департамента с наименьшим «Уровнем» (без уровня — в конце); при равенстве побеждает
   «Руководство департамента» (блок ''), затем порядок блоков.
3. Руководитель департамента (правило 2 дало его самого) подчиняется руководителю блока
   с наименьшим «Уровнем» по всем департаментам, у которого «Уровень» строго меньше уровня
   должности (неизвестный уровень должности — больше любого известного); при равенстве —
   первый по порядку дерева.
4. Ничего не нашлось — «Акционер / руководство» (admin = None, admin_rule = "root").
Кандидат, чьи ключи пересекаются с ключами должности, — это она сама: он пропускается, и
руководитель ищется уровнем выше. admin_rule = "level", если уровень руководителя и
должности известен и у руководителя он строго меньше, иначе "structure".
"""

from collections.abc import Iterator
from typing import Any

from app.core.errors import AppError


def _ref(dep: dict[str, Any], blk: dict[str, Any], head: dict[str, Any]) -> dict[str, Any]:
    """Должность руководителя блока: key — первый ключ слитой должности, как у связей."""
    return {
        "key": head["keys"][0],
        "keys": list(head["keys"]),
        "position": head["position"],
        "department": dep["name"],
        "block": blk["name"],
    }


def _copy(ref: dict[str, Any]) -> dict[str, Any]:
    return {**ref, "keys": list(ref["keys"])}


def _heads(chart: dict[str, Any]) -> Iterator[tuple[dict[str, Any], dict[str, Any]]]:
    """(департамент, блок) с руководителем — в порядке дерева."""
    for dep in chart["root"]["departments"]:
        for blk in dep["blocks"]:
            if blk["head"] is not None:
                yield dep, blk


def _level_key(level: int | None) -> tuple[bool, int]:
    """Порядок по «Уровню»: без уровня — в конце."""
    return (level is None, level or 0)


def _find(
    chart: dict[str, Any], keys: set[str]
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """(департамент, блок, должность) — первая должность дерева с одним из ключей."""
    for dep in chart["root"]["departments"]:
        for blk in dep["blocks"]:
            for p in blk["positions"]:
                if keys & set(p["keys"]):
                    return dep, blk, p
    raise AppError(404, "Должность не найдена в текущей оргструктуре")


def subordination(chart: dict[str, Any], keys: list[str]) -> dict[str, Any]:
    dep, blk, position = _find(chart, set(keys))
    own = set(position["keys"])

    def is_self(head: dict[str, Any]) -> bool:
        return bool(own & set(head["keys"]))

    heads = list(_heads(chart))
    # min возвращает первый из равных — это и есть «по порядку блоков / дерева»
    admin: tuple[dict[str, Any], dict[str, Any]] | None = None
    if blk["head"] is not None and not is_self(blk["head"]):  # правило 1
        admin = dep, blk
    else:
        dep_head = min(  # правило 2
            ((d, b) for d, b in heads if d is dep),
            key=lambda db: (*_level_key(db[1]["head"]["level"]), db[1]["id"] != ""),
            default=None,
        )
        if dep_head is not None and not is_self(dep_head[1]["head"]):
            admin = dep_head
        else:  # правило 3
            level = position["level"]
            lower = [
                (d, b)
                for d, b in heads
                if not is_self(b["head"])
                and b["head"]["level"] is not None
                and (level is None or b["head"]["level"] < level)
            ]
            admin = min(lower, key=lambda db: db[1]["head"]["level"], default=None)

    out: dict[str, Any] = {
        "admin": None,
        "admin_rule": "root",  # правило 4
        "matrix": [_copy(m["target"]) for m in chart["matrix"] if own & set(m["source"]["keys"])],
        "matrix_subordinates": [
            _copy(m["source"]) for m in chart["matrix"] if own & set(m["target"]["keys"])
        ],
    }
    if admin is not None:
        head, level = admin[1]["head"], position["level"]
        by_level = head["level"] is not None and level is not None and head["level"] < level
        out["admin"] = _ref(admin[0], admin[1], head)
        out["admin_rule"] = "level" if by_level else "structure"
    return out
