"""Матричное подчинение в импорте оргструктуры (спринт 30, миграция 0025).

Хелпер matrix_xlsx используют и тесты шаблона оргструктуры (импортируют его отсюда).
Данные синтетические: «Синт-…», ячейки с ФИО — «Синт-Сотрудник NNN»."""

import io
import json
import logging

import httpx
import pytest
from openpyxl import Workbook
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import OrgReport
from app.db.models import OrgRow
from app.domain.reference import EMPTY_BLOCK
from app.services.org_import import ParsedRow, parse_org_xlsx, resolve_matrix
from tests.api.test_reference import login, make_org_xlsx, upload
from tests.api.test_risk_migration import alembic

# (департамент, блок, должность, уровень, ФИО, матричное подчинение)
MatrixRow = tuple[str, str, str, int | None, str | None, str | None]

TYPED_FIO = "Синт-Сотрудник 001"  # ФИО, вписанное в ячейку «Матричное подчинение»
DEP, BLOCK = "Синт-Деп", "Синт-Блок"
LABEL_ENGINEER = f"Синт-Инженер — {BLOCK} — {DEP}"
LABEL_ANALYST = f"Синт-Аналитик — {BLOCK} — {DEP}"
LABEL_ACCOUNTANT = f"Синт-Бухгалтер — {BLOCK} — {DEP}"
LABEL_DIRECTOR = f"Синт-Директор — {EMPTY_BLOCK} — {DEP}"


def matrix_xlsx(rows: list[MatrixRow]) -> bytes:
    """Синтетическая оргструктура со столбцом «Матричное подчинение». Строка rows — это
    (департамент, блок, должность, уровень, ФИО, матричное). Лист «Оргструктура»; перед
    заголовком пустая строка, поэтому заголовок — строка 2, первая строка данных — 3
    (номера строк Excel в отчёте не совпадают с номером в файле без пустой строки)."""
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Оргструктура"
    ws.append([])
    ws.append(
        ["Департамент", "Блок / направление", "Должность", "Уровень", "ФИО", "Матричное подчинение"]
    )
    for dep, block, position, level, fio, matrix in rows:
        ws.append([dep, block, position, level, fio, matrix])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def parsed(rows: list[MatrixRow]) -> list[ParsedRow]:
    return parse_org_xlsx(matrix_xlsx(rows)).rows


def resolved(rows: list[MatrixRow]) -> tuple[list[ParsedRow], dict[str, object]]:
    out = parsed(rows)
    return out, resolve_matrix(out)


def test_resolve_matrix_variants() -> None:
    out, rep = resolved(
        [
            (DEP, BLOCK, "Синт-Инженер", 3, "Синт-Сотрудник 101", None),
            (DEP, BLOCK, "Синт-Инженер", 3, "Синт-Сотрудник 102", None),
            (DEP, "", "Синт-Директор", 1, "Синт-Сотрудник 103", None),
            (DEP, EMPTY_BLOCK, "Синт-Директор", 1, "Синт-Сотрудник 104", None),
            # регистр, тире разного вида и лишние пробелы
            (DEP, BLOCK, "Синт-Аналитик", 4, None, "синт-инженер - синт-блок -  синт-деп"),
            (DEP, BLOCK, "Синт-Экономист", 4, None, "СИНТ-ИНЖЕНЕР – Синт-Блок – Синт-Деп"),
            # пустой блок адресуется как «Руководство департамента»
            (DEP, BLOCK, "Синт-Юрист", 4, None, LABEL_DIRECTOR),
            (DEP, BLOCK, "Синт-Логист", 4, None, None),
        ]
    )
    assert [r.sheet_row for r in out] == [3, 4, 5, 6, 7, 8, 9, 10]
    keys = [r.matrix_key for r in out]
    # цель — ключ первой строки должности, а не второй
    assert keys[:4] == [None] * 4
    assert keys[4] == keys[5] == f"{DEP}|{BLOCK}|Синт-Инженер" == out[0].key
    assert keys[6] == f"{DEP}||Синт-Директор" == out[2].key != out[3].key
    assert keys[7] is None
    assert rep == {
        "matrix_links": 3,
        "matrix_not_found": [],
        "matrix_self": [],
        "matrix_conflicts": [],
        "matrix_ambiguous": [],
    }


def test_resolve_matrix_report() -> None:
    out, rep = resolved(
        [
            (DEP, BLOCK, "Синт-Инженер", 3, "Синт-Сотрудник 101", None),
            (DEP, BLOCK, "Синт-Аналитик", 4, "Синт-Сотрудник 102", None),
            (DEP, BLOCK, "Синт-Юрист", 4, "Синт-Сотрудник 103", TYPED_FIO),  # строка 5
            (DEP, BLOCK, "Синт-Бухгалтер", 4, "Синт-Сотрудник 104", LABEL_ACCOUNTANT),
            (DEP, BLOCK, "Синт-Экономист", 4, "Синт-Сотрудник 105", LABEL_ENGINEER),  # строка 7
            (DEP, BLOCK, "Синт-Экономист", 4, "Синт-Сотрудник 106", LABEL_ANALYST),  # строка 8
            (DEP, BLOCK, "Синт-Логист", 4, "Синт-Сотрудник 107", ""),
            (DEP, BLOCK, "Синт-Логист", 4, "Синт-Сотрудник 108", "   "),
        ]
    )  # fmt: skip
    assert rep == {
        "matrix_links": 2,
        "matrix_not_found": [5],
        "matrix_self": [6],
        "matrix_conflicts": [7, 8],
        "matrix_ambiguous": [],
    }
    # связь на себя не сохраняется, а конфликтные связи сохраняются обе
    assert [r.matrix_key for r in out] == [
        None,
        None,
        None,
        None,
        f"{DEP}|{BLOCK}|Синт-Инженер",
        f"{DEP}|{BLOCK}|Синт-Аналитик",
        None,
        None,
    ]


def test_resolve_matrix_same_target_twice_is_one_link() -> None:
    """Две строки одной должности с одной целью — одна связь, без конфликта."""
    _, rep = resolved(
        [
            (DEP, BLOCK, "Синт-Инженер", 3, None, None),
            (DEP, BLOCK, "Синт-Экономист", 4, None, LABEL_ENGINEER),
            (DEP, BLOCK, "Синт-Экономист", 4, None, LABEL_ENGINEER.lower()),
        ]
    )
    assert rep["matrix_links"] == 1 and rep["matrix_conflicts"] == []


def test_resolve_matrix_ambiguous() -> None:
    """Подпись совпала с несколькими должностями (отличаются только регистром) —
    связь не создаётся, строка попадает в matrix_ambiguous."""
    out, rep = resolved(
        [
            (DEP, BLOCK, "Синт-Инженер", 3, None, None),
            (DEP, BLOCK, "СИНТ-ИНЖЕНЕР", 3, None, None),
            (DEP, BLOCK, "Синт-Аналитик", 4, None, LABEL_ENGINEER),
        ]
    )
    assert rep == {
        "matrix_links": 0,
        "matrix_not_found": [],
        "matrix_self": [],
        "matrix_conflicts": [],
        "matrix_ambiguous": [5],
    }
    assert all(r.matrix_key is None for r in out)


def test_row_no_counts_non_empty_rows() -> None:
    """row_no — счётчик непустых строк (с заголовком), sheet_row — номер строки Excel."""
    out = parsed(
        [(DEP, BLOCK, "Синт-Инженер", 3, None, None), (DEP, BLOCK, "Синт-Аналитик", 4, None, None)]
    )
    assert [(r.row_no, r.sheet_row) for r in out] == [(2, 3), (3, 4)]


def padded(label: str, length: int) -> str:
    """Подпись длиной length: лишние пробелы перед первым тире (края ячейки не обрезаются)."""
    head, tail = label.split(" — ", 1)
    return head + " " * (length - len(label) + 1) + "— " + tail


def test_resolve_matrix_long_cell_is_not_found(monkeypatch: pytest.MonkeyPatch) -> None:
    """Ячейка длиннее 1000 символов — «не найдено» без сопоставления (аудит безопасности
    спринта 30): подпись должности такой длины не бывает, а сравнение не тратит время."""
    from app.services import org_import  # noqa: PLC0415

    compared: list[int] = []
    match_key = org_import.label_match_key

    def spy(text: str) -> str:
        compared.append(len(text))
        return match_key(text)

    monkeypatch.setattr(org_import, "label_match_key", spy)
    out, rep = resolved(
        [
            (DEP, BLOCK, "Синт-Инженер", 3, None, None),
            (DEP, BLOCK, "Синт-Аналитик", 4, None, padded(LABEL_ENGINEER, 1000)),  # строка 4
            (DEP, BLOCK, "Синт-Экономист", 4, None, padded(LABEL_ENGINEER, 1001)),  # строка 5
        ]
    )
    assert [len(r.matrix_raw or "") for r in out] == [0, 1000, 1001]
    assert [r.matrix_key for r in out] == [None, out[0].key, None]
    assert rep["matrix_links"] == 1 and rep["matrix_not_found"] == [5]
    assert max(compared) == 1000  # текст длиннее 1000 символов не сравнивался


async def test_import_matrix_api(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await login(client, "admin")
    caplog.set_level(logging.DEBUG)
    r = await upload(
        client,
        matrix_xlsx(
            [
                (DEP, BLOCK, "Синт-Инженер", 3, "Синт-Сотрудник 101", None),
                (DEP, BLOCK, "Синт-Аналитик", 4, "Синт-Сотрудник 102", LABEL_ENGINEER),
                (DEP, BLOCK, "Синт-Юрист", 4, "Синт-Сотрудник 103", TYPED_FIO),
            ]
        ),
    )
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["matrix_links"] == 1
    assert report["matrix_not_found"] == [5]
    assert report["matrix_self"] == report["matrix_conflicts"] == report["matrix_ambiguous"] == []
    rp = await client.get(f"/api/v1/imports/org/{r.json()['id']}/report")
    assert rp.json()["report"] == report
    dump = caplog.text + json.dumps(
        [{k: str(v) for k, v in rec.__dict__.items()} for rec in caplog.records],
        ensure_ascii=False,
    )
    for text_ in (r.text, rp.text, dump):
        assert TYPED_FIO not in text_
    assert any(getattr(rec, "matrix_links", None) == 1 for rec in caplog.records)

    rows = (
        (
            await db.execute(
                select(OrgRow).where(OrgRow.import_id == r.json()["id"]).order_by(OrgRow.id)
            )
        )
        .scalars()
        .all()
    )
    assert [(row.row_no, row.matrix_key) for row in rows] == [
        (2, None),
        (3, f"{DEP}|{BLOCK}|Синт-Инженер"),
        (4, None),
    ]


async def test_import_matrix_typed_with_qualifier(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Должность вписана руками с уточнением в скобках, как в столбце «Должность» файла, —
    связь находится: подпись строится по должности без уточнения."""
    await login(client, "admin")
    r = await upload(
        client,
        matrix_xlsx(
            [
                (DEP, BLOCK, "Синт-Инженер (ведущий)", 3, "Синт-Сотрудник 101", None),
                (DEP, BLOCK, "Синт-Аналитик", 4, None, f"Синт-Инженер (ведущий) — {BLOCK} — {DEP}"),
            ]
        ),
    )
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["matrix_links"] == 1
    assert report["matrix_not_found"] == report["matrix_ambiguous"] == []
    keys = (
        (
            await db.execute(
                select(OrgRow.matrix_key)
                .where(OrgRow.import_id == r.json()["id"])
                .order_by(OrgRow.id)
            )
        )
        .scalars()
        .all()
    )
    assert keys == [None, f"{DEP}|{BLOCK}|Синт-Инженер"]


async def test_import_without_matrix_column(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    r = await upload(client, make_org_xlsx())
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["matrix_links"] == 0
    assert report["matrix_not_found"] == report["matrix_self"] == []
    assert report["matrix_conflicts"] == report["matrix_ambiguous"] == []
    keys = (await db.execute(select(OrgRow.matrix_key))).scalars().all()
    assert keys and all(k is None for k in keys)


def test_old_report_reads_with_defaults() -> None:
    """Отчёты прежних загрузок без полей матрицы читаются со значениями по умолчанию."""
    old = OrgReport.model_validate({"new": [], "unchanged": 3})
    assert old.matrix_links == 0
    assert old.matrix_not_found == old.matrix_self == old.matrix_conflicts == []
    assert old.matrix_ambiguous == []


async def matrix_column(db: AsyncSession) -> list[tuple[str, int | None, str]]:
    rows = await db.execute(
        text(
            "SELECT column_name, character_maximum_length, is_nullable "
            "FROM information_schema.columns "
            "WHERE table_name = 'org_rows' AND column_name = 'matrix_key'"
        )
    )
    await db.commit()
    return [tuple(r) for r in rows.all()]  # type: ignore[misc]


async def test_migration_0025(db: AsyncSession) -> None:
    try:
        assert await matrix_column(db) == [("matrix_key", 500, "YES")]
        alembic("downgrade", "0024")
        assert await matrix_column(db) == []
        alembic("upgrade", "0025")
        assert await matrix_column(db) == [("matrix_key", 500, "YES")]
    finally:
        alembic("upgrade", "head")
    assert await matrix_column(db) == [("matrix_key", 500, "YES")]


def test_parsed_row_repr_hides_personal_data() -> None:
    """ФИО, руководитель, почта, телефон и текст матричной ячейки не попадают в repr строки
    (трассировки, отладочный вывод) — аудит безопасности спринта 30."""
    secret = {
        "fio": "Синт-Сотрудник 901",
        "manager_fio": "Синт-Сотрудник 902",
        "email": "synt-901@example.invalid",
        "phone": "+7 000 000-00-01",
        "matrix_raw": "Синт-Сотрудник 903",
    }
    row = ParsedRow(
        row_no=2,
        department=DEP,
        level=3,
        position_raw="Синт-Инженер",
        position_norm="Синт-Инженер",
        block=BLOCK,
        legal_entity=None,
        note=None,
        key=f"{DEP}|{BLOCK}|Синт-Инженер",
        **secret,
    )
    text = repr(row)
    assert "Синт-Инженер" in text
    for name, value in secret.items():
        assert value not in text and f"{name}=" not in text, name
