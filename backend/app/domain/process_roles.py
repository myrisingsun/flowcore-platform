"""Роли процесса — ссылки на должности (спринт 27, ADR-15): текст роли из должности и
сотрудников текущей оргструктуры. Чистые функции без I/O."""

import re
import unicodedata
from collections.abc import Iterable

VACANCY = "вакансия"
# признак вакансии в ФИО (без регистра); SQL-двойник правила — services/orgchart.vacant_sql
VACANCY_MARK = "ваканс"
_VACANCY_RE = re.compile(VACANCY_MARK, re.I)
_LETTER = r"[^\W\d_]"
_WORD_RE = re.compile(rf"{_LETTER}+(?:[-'’]{_LETTER}+)*")
_INITIALS_RE = re.compile(rf"{_LETTER}\.(?:{_LETTER}\.?)?")  # «А.», «А.Б.»
_TAIL_RE = re.compile(r"\s*(\([^()]*\))$")  # «(и.о.)» в конце


def is_vacant(fio: str | None) -> bool:
    """Строка оргструктуры без сотрудника или с пометкой «вакансия». Единое правило вакансии
    сервиса (органиграмма, роли процесса, назначения модуля рисков)."""
    value = (fio or "").strip()
    return not value or _VACANCY_RE.search(value) is not None


def short_fio(fio: str) -> str:
    """«Фамилия Имя Отчество» -> «Фамилия И.О.»; «Фамилия И. О. (и.о.)» -> «Фамилия И.О. (и.о.)».
    Не больше двух инициалов — из слов из букв (с дефисом, апострофом) и готовых инициалов,
    остальные слова пропускаются; скобки в конце сохраняются. Ни имени, ни инициалов — строка
    как есть. То же правило у экрана: общие случаи — docs/tests/raci/cases.json, short_fio."""
    fio = unicodedata.normalize("NFC", fio).strip()  # «й» из двух знаков — одна буква
    tail = _TAIL_RE.search(fio)
    words = (fio[: tail.start()] if tail else fio).split()
    surname, *rest = [word.rstrip(",;") for word in words] or [""]
    letters: list[str] = []
    for word in rest:
        if _WORD_RE.fullmatch(word):
            letters.append(word[0])
        elif _INITIALS_RE.fullmatch(word):
            letters += word.replace(".", "")
    if not letters:
        return fio
    initials = "".join(f"{x.upper()}." for x in letters[:2])
    return f"{surname} {initials}" + (f" {tail[1]}" if tail else "")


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
