"""Демо-оргструктура Застройщика: файл для обычной загрузки оргструктуры (`import_org`)."""

import random
from typing import Any

from app.demo.names import people
from app.demo.xlsx import book_bytes
from app.domain.reference import is_absent_in_org, normalize_position, position_label
from app.services.org_import import SHEET, TEMPLATE_TITLES

ORG_FILE = "Оргструктура-01122026.xlsx"  # дата структуры берётся из имени файла
ENTITIES = ("ООО «Демо Девелопмент»", "ООО «Демо Строй»")
BUILDING = {
    "Операционная дирекция",
    "Департамент безопасности",
}  # эти департаменты — в «Демо Строй»
OCCUPIED_SHARE = 0.6  # должностей с одним сотрудником
DOUBLE_SHARE = 0.05  # должностей с двумя сотрудниками
HEAD_MARK = "Руководство"  # блок руководства департамента


def org_positions(positions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Должности seed, которые есть в оргструктуре (без «[нет в оргструктуре]»)."""
    return [p for p in positions if not is_absent_in_org(p["block"])]


def position_labels(positions: list[dict[str, Any]]) -> list[str]:
    """Подписи должностей оргструктуры: так их пишут в ячейки ролей процессов."""
    return [
        position_label(p["department"], p["block"], normalize_position(p["position"]))
        for p in org_positions(positions)
    ]


def _heads(rows: list[dict[str, Any]]) -> dict[str, int]:
    """Департамент -> индекс руководителя: первая должность блока руководства, иначе первая."""
    out: dict[str, int] = {}
    for i, p in enumerate(rows):
        if (p["block"] or "").startswith(HEAD_MARK) and p["department"] not in out:
            out[p["department"]] = i
    for i, p in enumerate(rows):
        out.setdefault(p["department"], i)
    return out


def org_xlsx(rows: list[list[Any]]) -> bytes:
    """Книга оргструктуры: лист «Оргструктура» с шапкой шаблона; строка — уровень, департамент,
    ФИО, должность, блок, руководитель, матричное подчинение, юрлицо, примечание, почта,
    телефон."""
    return book_bytes({SHEET: [list(TEMPLATE_TITLES.values()), *rows]})


def developer_org_xlsx(rng: random.Random, positions: list[dict[str, Any]]) -> bytes:
    """Книга оргструктуры: строка на должность; около 60 % должностей занято одним
    сотрудником, около 5 % — двумя, остальные — вакансии (пустое ФИО). Руководитель —
    первый занятый руководитель департамента, у него самого поле пусто."""
    rows = org_positions(positions)
    heads = _heads(rows)
    head_idx = set(heads.values())
    rest = [i for i in range(len(rows)) if i not in head_idx]
    occupied = sorted(
        head_idx | set(rng.sample(rest, round(OCCUPIED_SHARE * len(rows)) - len(head_idx)))
    )
    double = set(
        rng.sample([i for i in occupied if i not in head_idx], round(DOUBLE_SHARE * len(rows)))
    )
    staff = iter(people(rng, len(occupied) + len(double)))
    fio: dict[int, list[Any]] = {i: [next(staff)] for i in occupied}
    for i in sorted(double):
        fio[i].append(next(staff))

    sheet: list[list[Any]] = []
    for i, p in enumerate(rows):
        manager = fio[heads[p["department"]]][0].fio if i != heads[p["department"]] else None
        entity = ENTITIES[1 if p["department"] in BUILDING else 0]
        level = 1 if i in head_idx else 2
        for person in fio.get(i) or [None]:
            sheet.append(
                [
                    level,
                    p["department"],
                    person.fio if person else None,
                    p["position"],
                    p["block"] or None,
                    manager,
                    None,  # матричное подчинение
                    entity,
                    None,  # примечание
                    person.email if person else None,
                    person.phone if person else None,
                ]
            )
    return org_xlsx(sheet)
