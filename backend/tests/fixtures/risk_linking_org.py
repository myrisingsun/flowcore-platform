"""Синтетические оргструктура и перечень процессов УК для увязки рисков (спринт 19).

Сотрудники — вымышленные «Тестов Т.Т.»-подобные строки: оргструктура требует ФИО в колонке
«ФИО», а тесты проверяют, что ни одна из этих строк не попадает в ответы модуля рисков,
журнал и выгрузки. Должности совпадают с текстами синтетической книги v3
(tests/fixtures/risk_v3_book.py), часть — нет (несопоставленное, неоднозначное)."""

import io
from typing import Any

from openpyxl import Workbook

from tests.fixtures.process_forms import make_process_xlsx

ORG_HEADERS = [
    "№",
    "Департамент",
    "Уровень",
    "ФИО",
    "Должность",
    "Блок / направление",
    "Непосредственный руководитель",
    "Юридическое лицо",
    "Примечание",
]
MANAGER = "Руководов Р.Р."
GI_PERSON, GI_PERSON_V2 = "Образцов О.О.", "Другов Д.Д."
SAFETY_PERSON = "Примеров П.П."
VACANCY = "вакансия"

DEP_DIR, DEP_TECH, DEP_CLIENT, DEP_DEV = (
    "Дирекция УК",
    "Техническая служба",
    "Клиентский сервис",
    "Развитие",
)
# (департамент, блок, должность, сотрудник или None — строка без сотрудника)
ORG_V1: list[tuple[str, str, str, str | None]] = [
    (DEP_DIR, "", "Генеральный директор", "Тестов Т.Т."),
    (DEP_DIR, "", "Финансовый директор", "Пробнова П.П."),
    (DEP_TECH, "", "Главный инженер", GI_PERSON),
    (DEP_TECH, "Охрана труда", "Инженер по охране труда", SAFETY_PERSON),
    (DEP_TECH, "Диспетчерская", "Диспетчер", "Опытов О.О."),
    (DEP_TECH, "Диспетчерская", "Диспетчер", None),
    (DEP_CLIENT, "", "Руководитель клиентского сервиса", "Макетов М.М."),
    (DEP_DEV, "Объекты", "Директор по развитию", "Эталонов Э.Э."),
    (DEP_DEV, "Проекты", "Директор по развитию", VACANCY),
    (DEP_DEV, "Объекты", "Должность 1", "Синтетиков С.С."),
]
# v2: на должности главного инженера — другой сотрудник, инженер по охране труда — вакансия
ORG_V2 = [
    (d, b, p, GI_PERSON_V2 if p == "Главный инженер" else VACANCY if f == SAFETY_PERSON else f)
    for d, b, p, f in ORG_V1
]
PERSONS = sorted({f for *_, f in ORG_V1 + ORG_V2 if f and f != VACANCY} | {MANAGER})
# фамилии отдельно: в ответах не должно быть и их
SURNAMES = sorted({p.split()[0] for p in PERSONS})


def key(department: str, block: str, position: str) -> str:
    return f"{department}|{block}|{position}"


GI_KEY = key(DEP_TECH, "", "Главный инженер")
SAFETY_KEY = key(DEP_TECH, "Охрана труда", "Инженер по охране труда")
FD_KEY = key(DEP_DIR, "", "Финансовый директор")
CLIENT_KEY = key(DEP_CLIENT, "", "Руководитель клиентского сервиса")
DEV_KEYS = (key(DEP_DEV, "Объекты", "Директор по развитию"),
            key(DEP_DEV, "Проекты", "Директор по развитию"))  # fmt: skip
DISPATCHER_KEY = key(DEP_TECH, "Диспетчерская", "Диспетчер")


def make_org(rows: list[tuple[str, str, str, str | None]] = ORG_V1) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Оргструктура"
    ws.append(ORG_HEADERS)
    for n, (dep, block, pos, person) in enumerate(rows, start=1):
        ws.append([n, dep, 2, person, pos, block, MANAGER, "ООО «Синт-УК»", None])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _proc(number: str, name: str) -> list[Any]:
    return [number, name, "Основные", None, None, None, None, None, None, None, None, None]


PROCESSES_V1 = [
    _proc("1.", "Управление УК"),
    _proc("1.1.", "Финансы"),
    _proc("1.1.1.", "Работа с дебиторской задолженностью"),
    _proc("2.", "Эксплуатация"),
    _proc("2.2.", "Техническое обслуживание"),
]
PROCESSES_V2 = [*PROCESSES_V1, _proc("2.2.4.", "Аварийное обслуживание")]


def make_processes(rows: list[list[Any]] = PROCESSES_V1) -> bytes:
    return make_process_xlsx(rows=rows)
