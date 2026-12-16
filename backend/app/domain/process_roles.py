"""Роли процесса — ссылки на должности (спринт 27, ADR-15): текст роли из должности и
сотрудников текущей оргструктуры. Чистые функции без I/O."""

import re
from collections.abc import Iterable

VACANCY = "вакансия"
# признак вакансии в ФИО (без регистра); SQL-двойник правила — services/orgchart.vacant_sql
VACANCY_MARK = "ваканс"
_VACANCY_RE = re.compile(VACANCY_MARK, re.I)


def is_vacant(fio: str | None) -> bool:
    """Строка оргструктуры без сотрудника или с пометкой «вакансия». Единое правило вакансии
    сервиса (органиграмма, роли процесса, назначения модуля рисков)."""
    value = (fio or "").strip()
    return not value or _VACANCY_RE.search(value) is not None


def short_fio(fio: str) -> str:
    """«Фамилия Имя Отчество» -> «Фамилия И.О.»; уже сокращённое «Фамилия И.О.» — как есть."""
    surname, *rest = fio.split()
    initials = "".join(f"{part[0].upper()}." for word in rest for part in word.split(".") if part)
    return f"{surname} {initials}" if initials else surname


def role_text(position: str, fios: Iterable[str | None]) -> str:
    """«Должность — Фамилия И.О.[, …]» по сотрудникам должности (порядок строк, без повторов);
    без сотрудников — «Должность — вакансия»."""
    names: list[str] = []
    for fio in fios:
        if is_vacant(fio):
            continue
        name = short_fio(str(fio))
        if name not in names:
            names.append(name)
    return f"{position} — {', '.join(names) if names else VACANCY}"
