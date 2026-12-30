"""Шаблон и загрузка справочников процессов из Excel (спринт 46, ADR-35): заголовки и строки
шаблона четырёх справочников, предпросмотр и применение, пустая ячейка и отсутствующий столбец,
ошибка в любой строке — ничего не записывается, повторы и конфликты, точки и условия, предел
записей, чужой файл, роли и контуры. Названия — только синтетика «Синт-…»."""

import io
import logging
import zipfile
from typing import Any

import httpx
import pytest
from openpyxl import Workbook, load_workbook
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.schemas import DictionaryImportOut
from app.db.models import ChangeLog, ControlPoint, ExternalParty, ProcessArtifact
from app.services.xlsx import MAX_UPLOAD_BYTES
from tests.api.test_process_dictionaries import ARTIFACTS, PARTIES, created
from tests.api.test_process_edit import DEV, MC
from tests.api.test_process_outputs import MODEL
from tests.api.test_processes import login

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DICT = f"{MODEL}/dictionaries"
SHEETS = {
    "artifacts": ("Документы и информация", ["Название", "Вид", "Описание"]),
    "parties": ("Внешние стороны", ["Название", "Описание"]),
    "points": ("Контрольные точки", ["Контрольная точка", "Вид", "Описание точки"]),
    "conditions": ("Условия", ["Условие", "Значение", "Описание условия"]),
}
ACT, REF, DEAL = "Синт-Акт", "Синт-Справка", "Синт-Договор"
BANK, SUPPLIER = "Синт-Банк", "Синт-Поставщик"
STAGE, AUDIT, FINAL = "Синт-Этап", "Синт-Аудит", "Синт-Приёмка"
WEATHER, SEASON = "Синт-Погода", "Синт-Сезон"


def book(kind: str, rows: list[list[Any]], titles: list[str] | None = None) -> bytes:
    """Файл загрузки: лист справочника, шапка (по умолчанию — столбцы справочника), строки."""
    sheet, heads = SHEETS[kind]
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = sheet
    ws.append(titles or heads)
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


async def send(
    client: httpx.AsyncClient,
    kind: str,
    data: bytes,
    *,
    dry_run: bool = False,
    headers: dict[str, str] = DEV,
) -> httpx.Response:
    params = {"dry_run": "true"} if dry_run else {}
    return await client.post(
        f"{DICT}/{kind}/import",
        params=params,
        files={"file": ("d.xlsx", data, XLSX)},
        headers=headers,
    )


def summary(r: httpx.Response, status: int) -> dict[str, Any]:
    assert r.status_code == status, r.text
    assert r.headers["cache-control"] == "no-store"
    body = r.json()
    assert "sheets" not in body  # только у вида stages
    assert not [e for e in body["errors"] if "sheet" in e]
    return DictionaryImportOut.model_validate(body).model_dump(exclude={"kind", "sheets"})


def counts(created: int = 0, updated: int = 0, unchanged: int = 0) -> dict[str, Any]:
    return {"created": created, "updated": updated, "unchanged": unchanged, "errors": []}


async def entries(client: httpx.AsyncClient, url: str, headers: dict[str, str] = DEV) -> Any:
    r = await client.get(MODEL, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()[url]


async def point(client: httpx.AsyncClient, name: str, kind: str, **extra: Any) -> dict[str, Any]:
    r = await client.post(
        f"{MODEL}/control-points", json={"name": name, "kind": kind, **extra}, headers=DEV
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


async def condition(
    client: httpx.AsyncClient, name: str, values: list[str], description: str | None = None
) -> dict[str, Any]:
    r = await client.post(
        f"{MODEL}/conditions",
        json={"name": name, "values": values, "description": description},
        headers=DEV,
    )
    assert r.status_code == 201, r.text
    return dict(r.json())


async def seed(client: httpx.AsyncClient) -> None:
    """По две записи в каждом справочнике (вид и описание у одной из них)."""
    await created(client, ARTIFACTS, {"name": ACT, "kind": "document", "description": "Синт-о"})
    await created(client, ARTIFACTS, {"name": REF})
    await created(client, PARTIES, {"name": BANK, "description": "Синт-о"})
    await created(client, PARTIES, {"name": SUPPLIER})
    await point(client, STAGE, "milestone", description="Синт-о")
    await point(client, AUDIT, "control")
    await condition(client, WEATHER, ["Синт-дождь", "Синт-снег"], "Синт-о")
    await condition(client, SEASON, ["Синт-лето"])


# --- шаблон ---------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", list(SHEETS))
async def test_template_has_headers_and_rows(
    client: httpx.AsyncClient, users: dict[str, str], kind: str
) -> None:
    """Шаблон: лист и заголовки справочника, строки — текущие записи (у условий — по строке на
    значение, у вида — подпись); no-store; гость скачивает так же; шаблон загружается обратно
    без изменений."""
    await login(client, "admin")
    await seed(client)
    r = await client.get(f"{DICT}/{kind}/template.xlsx", headers=DEV)
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert r.headers["content-type"] == XLSX
    assert "attachment" in r.headers["content-disposition"]
    wb = load_workbook(io.BytesIO(r.content))
    sheet, heads = SHEETS[kind]
    assert wb.sheetnames == [sheet, "Как заполнять"]
    rows = [[c for c in row] for row in wb[sheet].iter_rows(values_only=True)]
    expected = {
        "artifacts": [[ACT, "Документ", "Синт-о"], [REF, None, None]],
        "parties": [[BANK, "Синт-о"], [SUPPLIER, None]],
        "points": [[STAGE, "Веха", "Синт-о"], [AUDIT, "Контроль", None]],
        "conditions": [
            [WEATHER, "Синт-дождь", "Синт-о"],
            [WEATHER, "Синт-снег", "Синт-о"],
            [SEASON, "Синт-лето", None],
        ],
    }[kind]
    assert rows == [heads, *expected]

    r_back = await send(client, kind, r.content, dry_run=True)
    assert summary(r_back, 200) == counts(unchanged=2)

    await login(client, "viewer")
    r = await client.get(f"{DICT}/{kind}/template.xlsx", headers=DEV)
    assert r.status_code == 200


# --- предпросмотр и применение --------------------------------------------------------------


async def test_preview_then_apply(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """Файл: новая запись, запись с другим описанием, запись без изменений (название —
    с другим регистром). dry_run считает и ничего не пишет; применение — 201, изменения на
    месте, порядок новой записи — после последней, journal без названий."""
    await login(client, "admin")
    await created(client, ARTIFACTS, {"name": ACT, "kind": "document", "description": "Синт-о"})
    await created(client, ARTIFACTS, {"name": REF, "kind": "decision"})
    await created(client, ARTIFACTS, {"name": DEAL})
    before = await entries(client, "artifacts")
    data = book(
        "artifacts",
        [
            ["  синт-акт ", "документ", "Синт-о"],  # без изменений
            [REF, "Решение", "Синт-новое описание"],  # другое описание
            ["Синт-Письмо", "Информация", "Синт-письмо о"],  # новая
        ],
    )
    r = await send(client, "artifacts", data, dry_run=True)
    assert summary(r, 200) == counts(created=1, updated=1, unchanged=1)
    assert await entries(client, "artifacts") == before

    log_before = len((await db.execute(select(ChangeLog))).scalars().all())
    caplog.set_level(logging.INFO)  # поля журнала не должны совпадать с полями LogRecord
    r = await send(client, "artifacts", data)
    assert summary(r, 201) == counts(created=1, updated=1, unchanged=1)
    [entry] = [r for r in caplog.records if r.message == "dictionary_imported"]
    assert (entry.contour, entry.kind, entry.created_count, entry.errors) == (
        "developer",
        "artifacts",
        1,
        0,
    )
    assert "Синт-" not in caplog.text
    got = await entries(client, "artifacts")
    by_name = {e["name"]: e for e in got}
    assert by_name[REF]["description"] == "Синт-новое описание"
    assert by_name[ACT] == before[0]  # написание записи не меняется
    letter = by_name["Синт-Письмо"]
    assert (letter["kind"], letter["description"], letter["sort"]) == (
        "information",
        "Синт-письмо о",
        4,
    )
    new = (await db.execute(select(ChangeLog).order_by(ChangeLog.id))).scalars().all()[log_before:]
    assert sorted((c.entity, c.field) for c in new) == [
        ("process_artifact", "created"),
        ("process_artifact", "updated"),
    ]
    for c in new:
        assert c.old_value is None and c.new_value is None and c.comment is None
        assert c.entity_key.isdigit()


async def test_empty_cell_keeps_value(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Пустое «Описание» и пустой «Вид» не очищают поля; файл без столбца «Вид» не меняет вид."""
    await login(client, "admin")
    await created(client, ARTIFACTS, {"name": ACT, "kind": "document", "description": "Синт-о"})
    await created(client, ARTIFACTS, {"name": REF, "kind": "decision", "description": "Синт-р"})
    before = await entries(client, "artifacts")
    data = book("artifacts", [[ACT, None, None]])
    assert summary(await send(client, "artifacts", data), 201) == counts(unchanged=1)
    assert await entries(client, "artifacts") == before
    data = book("artifacts", [[REF, "Синт-новое"], [ACT, None]], ["Название", "Описание"])
    assert summary(await send(client, "artifacts", data), 201) == counts(updated=1, unchanged=1)
    got = {e["name"]: e for e in await entries(client, "artifacts")}
    assert (got[REF]["kind"], got[REF]["description"]) == ("decision", "Синт-новое")
    assert (got[ACT]["kind"], got[ACT]["description"]) == ("document", "Синт-о")


async def test_any_error_writes_nothing(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Одна строка с неизвестным видом: предпросмотр показывает ошибку, применение — 422
    с тем же списком, новые и изменённые строки файла не записаны."""
    await login(client, "admin")
    await created(client, ARTIFACTS, {"name": ACT})
    before = await entries(client, "artifacts")
    log_before = len((await db.execute(select(ChangeLog))).scalars().all())
    data = book("artifacts", [["Синт-Письмо", "Информация", None], [ACT, "Синт-вид", "Синт-о"]])
    r = await send(client, "artifacts", data, dry_run=True)
    assert r.status_code == 200
    assert r.json()["errors"] == [{"row": 3, "code": "bad_kind"}]
    r = await send(client, "artifacts", data)
    assert r.status_code == 422 and r.headers["cache-control"] == "no-store"
    assert r.json()["errors"] == [{"row": 3, "code": "bad_kind"}]
    assert "Синт-" not in r.text
    assert await entries(client, "artifacts") == before
    assert len((await db.execute(select(ChangeLog))).scalars().all()) == log_before


@pytest.mark.parametrize(
    ("row", "code"),
    [
        ([None, None, "Синт-о"], "empty_name"),
        (["Ж" * 501, None, None], "name_too_long"),
        ([ACT, None, "Ж" * 2001], "description_too_long"),
    ],
)
async def test_artifact_row_errors(
    client: httpx.AsyncClient, users: dict[str, str], row: list[Any], code: str
) -> None:
    await login(client, "admin")
    r = await send(client, "artifacts", book("artifacts", [row]), dry_run=True)
    assert r.status_code == 200 and r.json()["errors"] == [{"row": 2, "code": code}]
    assert "Синт-" not in r.text


async def test_party_name_limit_is_300(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    await login(client, "admin")
    data = book("parties", [["Ж" * 300, None], ["Ж" * 301, None]])
    r = await send(client, "parties", data, dry_run=True)
    assert r.json()["created"] == 1 and r.json()["errors"] == [{"row": 3, "code": "name_too_long"}]


async def test_duplicate_rows(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Review Focus 5: одно название дважды с одинаковыми значениями — не ошибка, запись одна;
    с разными значениями одного поля — conflict в обеих строках; пустая ячейка у второй
    строки с другим значением не конфликтует."""
    await login(client, "admin")
    same = book(
        "artifacts",
        [[ACT, "Документ", "Синт-о"], ["  синт-акт", "документ", "Синт-о"], [ACT, None, None]],
    )
    assert summary(await send(client, "artifacts", same), 201) == counts(created=1)
    [act] = await entries(client, "artifacts")
    assert (act["name"], act["kind"], act["description"]) == (ACT, "document", "Синт-о")

    diff = book(
        "artifacts",
        [
            [ACT, None, "Синт-раз"],
            [REF, "Решение", None],
            ["синт-акт", None, "Синт-два"],
            [REF, None, "Синт-р"],
        ],
    )
    r = await send(client, "artifacts", diff, dry_run=True)
    assert r.json()["errors"] == [{"row": 2, "code": "conflict"}, {"row": 4, "code": "conflict"}]
    assert (await send(client, "artifacts", diff)).status_code == 422
    assert [e["name"] for e in await entries(client, "artifacts")] == [ACT]


async def test_points_and_conditions(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Точки: новая и обновлённая; пустой «Вид» у новой — bad_kind, у существующей — без
    изменений. Условия: новое значение у существующего условия, описание условия
    перезаписывается; разные описания одного условия в двух строках — conflict."""
    await login(client, "admin")
    await seed(client)
    # точки
    data = book(
        "points",
        [
            [STAGE, "Контроль", "Синт-новое описание"],  # обновлена
            [AUDIT, None, None],  # пусто — без изменений
            [FINAL, "решение", "Синт-приёмка о"],  # новая
        ],
    )
    assert summary(await send(client, "points", data), 201) == counts(1, 1, 1)
    got = {p.name: p for p in (await db.execute(select(ControlPoint))).scalars()}
    await db.commit()
    assert (got[STAGE].kind, got[STAGE].description) == ("control", "Синт-новое описание")
    assert (got[AUDIT].kind, got[AUDIT].description) == ("control", None)
    assert (got[FINAL].kind, got[FINAL].sort) == ("decision", 3)
    bad = book("points", [[FINAL + "2", None, "Синт-о"], [AUDIT, "Синт-вид", None]])
    r = await send(client, "points", bad, dry_run=True)
    assert r.json()["errors"] == [{"row": 2, "code": "bad_kind"}, {"row": 3, "code": "bad_kind"}]
    assert len(await entries(client, "control_points")) == 3

    # условия
    data = book(
        "conditions",
        [
            [WEATHER, "Синт-дождь", "Синт-новое описание условия"],
            [WEATHER, "Синт-град", None],  # новое значение
            [SEASON, "Синт-лето", None],  # без изменений
            ["Синт-Объект", "Синт-жилой", "Синт-описание объекта"],  # новое условие
        ],
    )
    r = await send(client, "conditions", data, dry_run=True)
    assert summary(r, 200) == counts(1, 1, 1)
    assert summary(await send(client, "conditions", data), 201) == counts(1, 1, 1)
    cond = {c["name"]: c for c in await entries(client, "conditions")}
    assert cond[WEATHER]["description"] == "Синт-новое описание условия"
    assert [v["name"] for v in cond[WEATHER]["values"]] == ["Синт-дождь", "Синт-снег", "Синт-град"]
    assert cond["Синт-Объект"]["description"] == "Синт-описание объекта"
    assert [v["name"] for v in cond[SEASON]["values"]] == ["Синт-лето"]
    clash = book(
        "conditions",
        [
            [SEASON, "Синт-лето", "Синт-раз"],
            [WEATHER, "Синт-снег", None],
            [SEASON, "Синт-зима", "Синт-два"],
        ],
    )
    r = await send(client, "conditions", clash, dry_run=True)
    assert r.json()["errors"] == [{"row": 2, "code": "conflict"}, {"row": 4, "code": "conflict"}]
    sep = book("conditions", [[WEATHER, "Синт:да", None]])
    r = await send(client, "conditions", sep, dry_run=True)
    assert r.json()["errors"] == [{"row": 2, "code": "separators"}]
    assert (await send(client, "conditions", clash)).status_code == 422


async def test_limit_rows(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Файл, после которого справочник превысил бы 5000 записей, — limit; записи не создаются."""
    await login(client, "admin")
    for table in ("process_artifact", "external_party"):
        await db.execute(
            text(
                f"INSERT INTO {table} (contour, name, name_key, sort) "  # noqa: S608 — константы
                "SELECT 'developer', 'Синт-' || i, 'синт-' || i, i FROM generate_series(1, 4999) i"
            )
        )
    await db.commit()
    for kind, model in (("artifacts", ProcessArtifact), ("parties", ExternalParty)):
        extra: list[list[Any]] = [["Синт-новая-1", None], ["Синт-новая-2", None]]
        data = book(kind, [[*row, None][: len(SHEETS[kind][1])] for row in extra])
        r = await send(client, kind, data, dry_run=True)
        assert r.json()["created"] == 1
        assert r.json()["errors"] == [{"row": 3, "code": "limit"}]
        assert (await send(client, kind, data)).status_code == 422
        count = len((await db.execute(select(model.id).where(model.contour == "developer"))).all())
        assert count == 4999
        one = book(kind, [[*extra[0], None][: len(SHEETS[kind][1])]])
        assert summary(await send(client, kind, one), 201)["created"] == 1


async def test_wrong_file(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Файл без шапки нужного справочника — 422 с названием листа; чужая шапка — тоже."""
    await login(client, "admin")
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.append(["Синт-раз", "Синт-два"])
    buf = io.BytesIO()
    wb.save(buf)
    for kind, (sheet, _) in SHEETS.items():
        for data in (buf.getvalue(), book("points" if kind != "points" else "parties", [])):
            r = await send(client, kind, data)
            assert r.status_code == 422, kind
            assert r.json()["detail"] == f"В файле нет листа «{sheet}» с нужными столбцами"
            r = await send(client, kind, data, dry_run=True)
            assert r.status_code == 422, kind


async def test_roles_and_contours(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    """Гость: шаблон 200, загрузка и предпросмотр — 403; пользователь загружает. Пользователь
    без доступа к контуру — 403 (ADR-08, как весь API); загрузка в mc не трогает developer."""
    await login(client, "admin")
    await created(client, ARTIFACTS, {"name": ACT})
    data = book("artifacts", [[REF, None, None]])

    await login(client, "viewer")
    assert (await client.get(f"{DICT}/artifacts/template.xlsx", headers=DEV)).status_code == 200
    assert (await send(client, "artifacts", data)).status_code == 403
    assert (await send(client, "artifacts", data, dry_run=True)).status_code == 403
    assert len(await entries(client, "artifacts")) == 1

    await login(client, "mc_admin")
    assert (await client.get(f"{DICT}/artifacts/template.xlsx", headers=DEV)).status_code == 403
    assert (await send(client, "artifacts", data, headers=DEV)).status_code == 403

    await login(client, "calc_user")
    assert summary(await send(client, "artifacts", data), 201) == counts(created=1)
    mc = book("artifacts", [[ACT, "Документ", None]])
    await login(client, "both_admin")
    assert summary(await send(client, "artifacts", mc, headers=MC), 201) == counts(created=1)
    assert [e["name"] for e in await entries(client, "artifacts", MC)] == [ACT]
    assert [e["kind"] for e in await entries(client, "artifacts")] == [None, None]
    r = await client.get(f"{DICT}/artifacts/template.xlsx", headers=MC)
    rows = list(load_workbook(io.BytesIO(r.content)).active.iter_rows(values_only=True))  # type: ignore[union-attr]
    assert rows == [("Название", "Вид", "Описание"), (ACT, "Документ", None)]


async def test_other_dictionary_sheet_is_rejected(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Шаблон «Документы и информация» не принимается как «Внешние стороны» и наоборот (шапка
    «Название» у обоих): 422 с названием нужного листа, записи не создаются."""
    await login(client, "admin")
    for kind, other in (("parties", "artifacts"), ("artifacts", "parties")):
        data = book(
            other, [["Синт-Чужая", None]] if other == "parties" else [["Синт-Чужая", None, None]]
        )
        for dry_run in (True, False):
            r = await send(client, kind, data, dry_run=dry_run)
            assert r.status_code == 422, (kind, dry_run)
            assert (
                r.json()["detail"] == f"В файле нет листа «{SHEETS[kind][0]}» с нужными столбцами"
            )
    assert await entries(client, "artifacts") == [] and await entries(client, "parties") == []


async def test_not_xlsx_name_is_rejected(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Имя файла не .xlsx — 400, как у остальных загрузок."""
    await login(client, "admin")
    data = book("artifacts", [[ACT, None, None]])
    r = await client.post(
        f"{DICT}/artifacts/import", files={"file": ("d.csv", data, XLSX)}, headers=DEV
    )
    assert r.status_code == 400 and r.json()["detail"] == "Допускаются только файлы .xlsx"


async def test_limits_of_conditions_and_points(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Предел 100 условий и 50 значений у условия, 5000 точек: строка сверх предела — только
    ошибка limit, запись не учитывается в счётчиках; применение — 422, ничего не записано."""
    await login(client, "admin")
    await db.execute(
        text(
            "INSERT INTO process_condition (contour, name, name_key, sort) "
            "SELECT 'developer', 'Синт-у' || i, 'синт-у' || i, i FROM generate_series(1, 100) i"
        )
    )
    await db.execute(
        text(
            "INSERT INTO process_condition_value (contour, condition_id, name, name_key, sort) "
            "SELECT 'developer', c.id, 'Синт-з' || i, 'синт-з' || i, i "
            "FROM process_condition c, generate_series(1, 50) i WHERE c.name_key = 'синт-у1'"
        )
    )
    await db.execute(
        text(
            "INSERT INTO control_point (contour, name, name_key, kind, sort) "
            "SELECT 'developer', 'Синт-т' || i, 'синт-т' || i, 'control', i "
            "FROM generate_series(1, 5000) i"
        )
    )
    await db.commit()
    data = book(
        "conditions",
        [
            ["Синт-новое", "Синт-да", "Синт-описание"],  # 101-е условие
            ["Синт-у1", "Синт-лишнее", "Синт-описание"],  # 51-е значение
            ["Синт-у2", "Синт-да", None],  # в пределе
        ],
    )
    r = await send(client, "conditions", data, dry_run=True)
    assert r.status_code == 200, r.text
    assert r.json()["errors"] == [{"row": 2, "code": "limit"}, {"row": 3, "code": "limit"}]
    assert (r.json()["created"], r.json()["updated"], r.json()["unchanged"]) == (0, 1, 0)
    assert (await send(client, "conditions", data)).status_code == 422
    points = book("points", [["Синт-новая-точка", "Веха", None], ["Синт-т1", "Веха", None]])
    r = await send(client, "points", points, dry_run=True)
    assert r.json()["errors"] == [{"row": 2, "code": "limit"}]
    assert (r.json()["created"], r.json()["updated"]) == (0, 1)
    assert (await send(client, "points", points)).status_code == 422


# --- защита файла и шаблона -----------------------------------------------------------------


async def test_oversized_upload_is_413(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Файл больше 10 МБ — 413 до разбора."""
    await login(client, "admin")
    r = await send(client, "artifacts", b"0" * (MAX_UPLOAD_BYTES + 1))
    assert r.status_code == 413, r.text
    assert r.json()["detail"] == "Размер файла превышает 10 МБ"


async def test_macro_file_is_rejected(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Книга с xl/vbaProject.bin — 400, ничего не записывается."""
    await login(client, "admin")
    src = zipfile.ZipFile(io.BytesIO(book("artifacts", [[ACT, None, None]])))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
        for item in src.infolist():
            out.writestr(item, src.read(item))
        out.writestr("xl/vbaProject.bin", b"synt")
    for dry_run in (True, False):
        r = await send(client, "artifacts", buf.getvalue(), dry_run=dry_run)
        assert r.status_code == 400, r.text
        assert r.json()["detail"] == "Файлы с макросами не принимаются"
    assert await entries(client, "artifacts") == []


async def test_zip_bomb_is_rejected(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Zip-бомба (раздутый sharedStrings) — 422 до разбора книги."""
    await login(client, "admin")
    src = zipfile.ZipFile(io.BytesIO(book("artifacts", [[ACT, None, None]])))
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as out:
        for item in src.infolist():
            if item.filename != "xl/sharedStrings.xml":
                out.writestr(item, src.read(item))
        with out.open("xl/sharedStrings.xml", "w") as f:
            for _ in range(300):
                f.write(b"<" * (1024 * 1024))
    assert len(buf.getvalue()) < MAX_UPLOAD_BYTES
    r = await send(client, "artifacts", buf.getvalue())
    assert r.status_code == 422, r.text
    assert r.json()["detail"] == "Файл повреждён или слишком велик"


async def test_template_escapes_formulas(client: httpx.AsyncClient, users: dict[str, str]) -> None:
    """Название, похожее на формулу, в шаблоне — текст с quotePrefix, не формула."""
    await login(client, "admin")
    formula = '=HYPERLINK("x")'
    await created(client, ARTIFACTS, {"name": formula})
    r = await client.get(f"{DICT}/artifacts/template.xlsx", headers=DEV)
    assert r.status_code == 200
    cell = load_workbook(io.BytesIO(r.content))["Документы и информация"]["A2"]
    assert cell.value == formula and cell.data_type == "s" and cell.quotePrefix
