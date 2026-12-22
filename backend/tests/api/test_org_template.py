"""Шаблон оргструктуры (спринт 30, ADR-20): выгрузка последней загрузки в формате импорта.

Данные синтетические: «Синт-…», `synt-NNN@example.invalid`, `+7 000 000-00-NN`. Шаблон
содержит ФИО, почту и телефон, поэтому он только для admin и без кэша; значения не в логах."""

import io
import json
import logging
import zipfile
from typing import Any
from urllib.parse import unquote

import httpx
import pytest
from openpyxl import load_workbook
from openpyxl.worksheet.worksheet import Worksheet
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import OrgRow
from app.domain.reference import EMPTY_BLOCK, position_label
from app.services.org_import import _COLUMNS, TEMPLATE_TITLES, _header, facts_of_import
from tests.api.test_org_matrix import (
    BLOCK,
    DEP,
    LABEL_ANALYST,
    LABEL_DIRECTOR,
    LABEL_ENGINEER,
    TYPED_FIO,
    MatrixRow,
    matrix_xlsx,
)
from tests.api.test_reference import FIO_MARK, MAIL, PHONE, XLSX, login, upload

API = "/api/v1"
URL = f"{API}/imports/org/template.xlsx"
DEP2 = "Синт-Деп 2"
LABEL_LAWYER = f"Синт-Юрист — {BLOCK} — {DEP}"
LABEL_BOOKKEEPER = f"Синт-Бухгалтер — {BLOCK} — {DEP2}"
HEAD = [
    "Уровень",
    "Департамент",
    "ФИО",
    "Должность",
    "Блок / направление",
    "Непосредственный руководитель",
    "Матричное подчинение",
    "Юридическое лицо",
    "Примечание",
    "Почта",
    "Телефон",
]
# строки файла идут вперемешку, а в дереве должности сгруппированы по департаментам и блокам
ROWS: list[MatrixRow] = [
    (DEP, "", "Синт-Директор", 1, f"{FIO_MARK}101", None),  # лист 3, строка шаблона 2
    (
        DEP2,
        BLOCK,
        "Синт-Бухгалтер",
        4,
        f"{FIO_MARK}102",
        LABEL_DIRECTOR,
    ),  # связь между департаментами
    (DEP, BLOCK, "Синт-Инженер", 3, f"{FIO_MARK}103", None),
    (DEP, BLOCK, "Синт-Инженер", 3, f"{FIO_MARK}104", None),
    (DEP, BLOCK, "Синт-Аналитик", None, f"{FIO_MARK}105", "синт-инженер - синт-блок -  синт-деп"),
    (DEP, EMPTY_BLOCK, "Синт-Директор", 1, f"{FIO_MARK}106", None),  # слита с пустым блоком
    (DEP, BLOCK, "Синт-Юрист", 4, None, TYPED_FIO),  # не найдена: текст нигде не хранится
]
TREE_LABELS = [LABEL_DIRECTOR, LABEL_ENGINEER, LABEL_ANALYST, LABEL_LAWYER, LABEL_BOOKKEEPER]
ENRICH = """
UPDATE org_rows SET
  manager_fio = 'Синт-Руководитель ' || lpad(row_no::text, 3, '0'),
  legal_entity = CASE WHEN row_no % 2 = 0 THEN 'Синт-Юрлицо' END,
  note = CASE WHEN row_no % 3 = 0 THEN 'Синт-Примечание ' || row_no END,
  email = 'synt-' || lpad(row_no::text, 3, '0') || '@example.invalid',
  phone = '+7 000 000-00-' || lpad(row_no::text, 2, '0')
WHERE import_id = :i
"""


async def upload_rows(
    client: httpx.AsyncClient, db: AsyncSession, name: str = "Оргструктура-17092026.xlsx"
) -> int:
    """Admin загружает ROWS, контакты и прочие столбцы дописываются в БД; id загрузки."""
    await login(client, "admin")
    r = await upload(client, matrix_xlsx(ROWS), name)
    assert r.status_code == 201, r.text
    import_id: int = r.json()["id"]
    await db.execute(text(ENRICH), {"i": import_id})
    await db.commit()
    return import_id


def sheets(r: httpx.Response) -> tuple[Worksheet, Worksheet]:
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Оргструктура", "Должности", "Как заполнять"]
    return wb["Оргструктура"], wb["Должности"]


def column(ws: Worksheet, col: int) -> list[Any]:
    return [ws.cell(row=n, column=col).value for n in range(2, ws.max_row + 1)]


async def stored(db: AsyncSession, import_id: int) -> list[tuple[Any, ...]]:
    rows = await db.execute(
        select(
            OrgRow.row_no,
            OrgRow.department,
            OrgRow.level,
            OrgRow.fio,
            OrgRow.position_raw,
            OrgRow.position_norm,
            OrgRow.block,
            OrgRow.manager_fio,
            OrgRow.legal_entity,
            OrgRow.note,
            OrgRow.key,
            OrgRow.email,
            OrgRow.phone,
            OrgRow.matrix_key,
        )
        .where(OrgRow.import_id == import_id)
        .order_by(OrgRow.row_no)
    )
    return [tuple(r) for r in rows.all()]


def test_template_titles_are_recognized() -> None:
    assert list(TEMPLATE_TITLES.values()) == HEAD
    assert list(TEMPLATE_TITLES) == [
        "level",
        "department",
        "fio",
        "position",
        "block",
        "manager",
        "matrix",
        "legal_entity",
        "note",
        "email",
        "phone",
    ]
    assert set(TEMPLATE_TITLES) == set(_COLUMNS)
    for field, title in TEMPLATE_TITLES.items():
        assert _header(title) in _COLUMNS[field]


async def test_template_roles(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    r = await client.get(URL)
    assert r.status_code == 401 and "Синт-" not in r.text
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        r = await client.get(URL)
        assert r.status_code == 403, role
        await client.post(f"{API}/auth/logout")
    await login(client, "admin")
    r = await client.get(URL)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert r.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )


async def test_template_roundtrip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Скачанный шаблон, загруженный без правок: те же ключи, численность, связи и значения."""
    first_id = await upload_rows(client, db)
    before = (await client.get(f"{API}/orgchart")).json()["matrix"]
    assert len(before) == 2  # Бухгалтер → Директор, Аналитик → Инженер; Юрист — без связи
    rows_before = await stored(db, first_id)
    assert sum(row[-1] is not None for row in rows_before) == 2

    tpl = await client.get(URL)
    assert tpl.status_code == 200, tpl.text
    r = await upload(
        client, tpl.content, unquote(tpl.headers["content-disposition"].split("''")[1])
    )
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["new"] == [] and report["changed"] == [] and report["missing"] == []
    assert report["matrix_not_found"] == []
    assert report["matrix_self"] == report["matrix_conflicts"] == report["matrix_ambiguous"] == []
    assert report["invalid_emails"] == 0
    assert r.json()["rows_count"] == len(ROWS)
    second_id = r.json()["id"]
    assert second_id != first_id

    assert await facts_of_import(db, second_id) == await facts_of_import(db, first_id)
    assert (await client.get(f"{API}/orgchart")).json()["matrix"] == before
    rows_after = await stored(db, second_id)
    assert rows_after == rows_before  # и значения, и matrix_key (у «Юриста» его не было)
    assert r.json()["structure_date"] == "2026-09-17"


async def test_template_content(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await upload_rows(client, db)
    r = await client.get(URL)
    assert r.status_code == 200, r.text
    ws, lst = sheets(r)
    assert [c.value for c in ws[1]] == HEAD
    assert ws.freeze_panes == "A2"
    # строки — в порядке файла; блок как хранится, пустой блок — пустая ячейка
    assert column(ws, 4) == [
        "Синт-Директор",
        "Синт-Бухгалтер",
        "Синт-Инженер",
        "Синт-Инженер",
        "Синт-Аналитик",
        "Синт-Директор",
        "Синт-Юрист",
    ]
    assert column(ws, 5) == [None, BLOCK, BLOCK, BLOCK, BLOCK, EMPTY_BLOCK, BLOCK]
    assert column(ws, 2) == [DEP, DEP2, DEP, DEP, DEP, DEP, DEP]
    assert column(ws, 1) == [1, 4, 3, 3, None, 1, 4]
    assert column(ws, 3) == [f"{FIO_MARK}{n}" for n in range(101, 107)] + [None]
    assert column(ws, 6) == [f"Синт-Руководитель {n:03d}" for n in range(2, 9)]
    # «Матричное подчинение» — каноническая подпись должности-цели
    assert column(ws, 7) == [None, LABEL_DIRECTOR, None, None, LABEL_ENGINEER, None, None]
    assert column(ws, 8) == [None if n % 2 else "Синт-Юрлицо" for n in range(2, 9)]
    assert column(ws, 9) == [f"Синт-Примечание {n}" if n % 3 == 0 else None for n in range(2, 9)]
    assert column(ws, 10) == [f"synt-{n:03d}{MAIL}" for n in range(2, 9)]
    assert column(ws, 11) == [f"{PHONE}{n:02d}" for n in range(2, 9)]
    # лист «Должности»: подписи в порядке дерева, не файла
    assert lst["A1"].value == "Должность — Блок — Департамент"
    assert column(lst, 1) == TREE_LABELS
    tree = (await client.get(f"{API}/orgchart")).json()["root"]["departments"]
    assert TREE_LABELS == [
        position_label(d["name"], b["id"], p["position"])
        for d in tree
        for b in d["blocks"]
        for p in b["positions"]
    ]


async def test_template_filename(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await upload_rows(client, db)
    disposition = (await client.get(URL)).headers["content-disposition"]
    assert unquote(disposition.split("''")[1]) == "Оргструктура-17092026.xlsx"
    await upload_rows(client, db, name="org.xlsx")  # дата не в имени и не задана
    disposition = (await client.get(URL)).headers["content-disposition"]
    assert unquote(disposition.split("''")[1]) == "Оргструктура.xlsx"


async def test_template_has_validation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await upload_rows(client, db)
    ws, _ = sheets(await client.get(URL))
    validations = ws.data_validations.dataValidation
    assert len(validations) == 1
    dv = validations[0]
    assert dv.type == "list"
    assert dv.formula1 == f"'Должности'!$A$2:$A${len(TREE_LABELS) + 1}"
    assert dv.errorStyle == "warning" and dv.showErrorMessage
    # столбец G («Матричное подчинение»): строки данных и запас на 500 новых строк
    assert str(dv.sqref) == f"G2:G{len(ROWS) + 501}"


async def test_template_no_import_headers_only(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await login(client, "admin")
    r = await client.get(URL)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    assert unquote(r.headers["content-disposition"].split("''")[1]) == "Оргструктура.xlsx"
    wb = load_workbook(io.BytesIO(r.content))
    assert wb.sheetnames == ["Оргструктура", "Как заполнять"]
    ws = wb["Оргструктура"]
    assert [c.value for c in ws[1]] == HEAD
    assert ws.max_row == 1
    assert ws.data_validations.dataValidation == []


async def test_template_text_is_not_formula(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """ФИО и примечание, начинающиеся с «=» и «@», в шаблоне — текст, не формула."""
    import_id = await upload_rows(client, db)
    await db.execute(
        text(
            "UPDATE org_rows SET fio = '=Синт-Формула(1)', note = '@Синт-Примечание' "
            "WHERE import_id = :i AND row_no = 2"
        ),
        {"i": import_id},
    )
    await db.commit()
    r = await client.get(URL)
    ws, _ = sheets(r)
    assert ws["C2"].value == "=Синт-Формула(1)" and ws["C2"].data_type == "s"
    assert ws["I2"].value == "@Синт-Примечание" and ws["I2"].data_type == "s"
    # телефон «+7 …» тоже начинается с опасного знака
    assert ws["K2"].value == f"{PHONE}02" and ws["K2"].data_type == "s"
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        assert not any(b"<f>" in z.read(n) or b"<f " in z.read(n) for n in z.namelist())
    again = await upload(client, r.content, "org.xlsx")
    assert again.status_code == 201, again.text
    assert (await stored(db, again.json()["id"]))[0][3] == "=Синт-Формула(1)"


async def test_template_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    """Шаблон — по контуру запроса; роль проверяется в нём же (ADR-08)."""
    dev, mc = {"X-Contour": "developer"}, {"X-Contour": "mc"}
    await login(client, "both_admin")
    for headers, position in ((dev, "Синт-Инженер"), (mc, "Синт-МС-Инженер")):
        r = await client.post(
            f"{API}/imports/org",
            headers=headers,
            files={
                "file": ("org.xlsx", matrix_xlsx([(DEP, BLOCK, position, 3, None, None)]), XLSX)
            },
        )
        assert r.status_code == 201, r.text
    for headers, position in ((dev, "Синт-Инженер"), (mc, "Синт-МС-Инженер")):
        ws, _ = sheets(await client.get(URL, headers=headers))
        assert column(ws, 4) == [position]
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")  # роль только в mc: viewer не допущен
    assert (await client.get(URL, headers=mc)).status_code == 403
    assert (await client.get(URL, headers=dev)).status_code == 403
    await client.post(f"{API}/auth/logout")
    await login(client, "mc_admin")  # admin только в mc: данные Застройщика недоступны
    assert (await client.get(URL, headers=mc)).status_code == 200
    assert (await client.get(URL, headers=dev)).status_code == 403


async def test_template_not_logged(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await upload_rows(client, db)
    caplog.clear()
    caplog.set_level(logging.DEBUG)
    r = await client.get(URL)
    assert r.status_code == 200, r.text
    assert str(sheets(r)[0]["C2"].value).startswith(FIO_MARK)  # в файле ПДн есть, в логе — нет
    dump = caplog.text + json.dumps(
        [{k: str(v) for k, v in rec.__dict__.items()} for rec in caplog.records],
        ensure_ascii=False,
    )
    for mark in (FIO_MARK, "Синт-Руководитель", "synt-", "+7 000", "Синт-Юрлицо", TYPED_FIO):
        assert mark not in dump
    records = [rec for rec in caplog.records if rec.getMessage() == "org_template"]
    assert len(records) == 1
    rec = records[0]
    assert (getattr(rec, "contour", None), getattr(rec, "rows", None)) == ("developer", len(ROWS))
    assert getattr(rec, "user_id", None)
