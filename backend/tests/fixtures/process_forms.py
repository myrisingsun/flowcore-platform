"""Синтетический лист «Бизнес-процессы»: вымышленные владельцы «Синт-…», структура как у файла
заказчика (заголовок и пояснение над шапкой, шапка в строке 4)."""

import io
from typing import Any

from openpyxl import Workbook

HEADERS = [
    "№ БП",
    "Наименование бизнес-процесса",
    "Тип бизнес-процесса",
    "Бизнес-юнит",
    "Ответственное структурное подразделение",
    "Владелец бизнес-процесса",
    "Менеджер бизнес-процесса",
    "Методолог бизнес-процесса",
    "Уровень обеспечения ИТ составляющей (коммуникации)",
    "Направление",
    "Код по карте БП",
    "Примечание",
]
MGMT = "Процессы управления и развития"
MAIN = "Основные бизнес-процессы"
SUPPORT = "Обеспечивающие бизнес-процессы"
OWNER_A = "Синт-Владелец А.А."
OWNER_B = "Синт-Владелец Б.Б."

# (№, наименование, тип, БЮ, подразделение, владелец, менеджер, методолог, ИТ, направление,
#  код карты, примечание)
ROWS: list[list[Any]] = [
    ["1.", MGMT, MGMT, None, None, None, None, None, None, None, None, None],
    ["1.1.", "Стратегическое\nуправление", MGMT, "Управление и бэк-офис", "Дирекция",
     OWNER_A, "Синт-Менеджер В.В.", "Синт-Методолог [уточнить]", None, "Стратегия", "А", None],
    ["1.1.1.", "Разработка стратегии", MGMT, "Управление и бэк-офис", "Дирекция",
     OWNER_A, None, None, None, "Стратегия", "А.1", None],
    ["2.", MAIN, MAIN, None, None, None, None, None, None, None, "вид бизнеса", None],
    ["2.1.", "Девелопмент", MAIN, "Продукт", "Отдел продукта", OWNER_B, None, None, None,
     "Продукт", "Д", None],
    ["2.1.1. ", "Строительство\nобъекта", MAIN, "Строители", "Стройка\nучасток 1", OWNER_B,
     None, None, None, "СМР", "Д.2–Д.6", "Многострочное\nпримечание"],
    ["2.1.1.1", "Подпроцесс", MAIN, "Строители", "Стройка", OWNER_B, None, None, None,
     "СМР", "Д.9*", None],
    ["2.1.2.", "Альтернатива", MAIN, "Продажи", "Продажи", "[уточнить]", None, None, None,
     "Продажи", "Ш / Щ", None],
    ["3.", SUPPORT, SUPPORT, None, None, None, None, None, None, None, "—", None],
    ["3.1.", "Персонал", SUPPORT, "Управление и бэк-офис", "HR", OWNER_A, None, None, None,
     "Персонал", "Ф", None],
    # ошибки: нет номера, повтор номера, некорректный номер
    [None, "Строка без номера", SUPPORT, None, None, None, None, None, None, None, None, None],
    ["3.1.", "Повтор номера", SUPPORT, None, None, None, None, None, None, None, None, None],
    ["3.x", "Кривой номер", SUPPORT, None, None, None, None, None, None, None, None, None],
]  # fmt: skip


def make_process_xlsx(
    rows: list[list[Any]] | None = None, sheet: str = "Бизнес-процессы", other_first: bool = True
) -> bytes:
    wb = Workbook()
    ws0 = wb.active
    assert ws0 is not None
    if other_first:  # лист «Функциональная матрица» идёт первым, как у заказчика
        ws0.title = "Функциональная матрица"
        ws0.append(["№ п/п", "Дирекция"])
        ws = wb.create_sheet(sheet)
    else:
        ws0.title = sheet
        ws = ws0
    ws.append(["Перечень бизнес-процессов (синтетика)"])
    ws.append(["Источник: синтетический"])
    ws.append([])
    ws.append(HEADERS)
    for r in ROWS if rows is None else rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
