"""Индекс процесса — код по карте (спринт 34, ADR-24): подсказка в next-number, код при
создании (без поля — сервер, с полем — значение пользователя), уникальность кода по схеме
(409 при создании и правке, предупреждение при загрузке), изоляция контуров, параллельное
создание под блокировкой перечня, подсказка длиннее столбца map_code.

Только синтетические названия «Синт-процесс …», без ФИО."""

import asyncio
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import ChangeLog, Process, ProcessEdit
from tests.api.test_process_edit import MC, get_process, history, patch, relogin
from tests.api.test_process_editor import API, create, next_number, numbers, preview
from tests.api.test_processes import XLSX, login, upload
from tests.fixtures.process_forms import MAIN, MGMT, SUPPORT, make_process_xlsx


def row(number: str, code: str | None, kind: str = MAIN) -> list[Any]:
    """Строка листа «Бизнес-процессы»: №, наименование, тип, …, код по карте (11-й столбец)."""
    return [number, f"Синт-процесс {number}", kind, *[None] * 7, code, None]


# коды как у Застройщика: стандартные, не по номеру и исторические нестандартные
ROWS = [
    row("1", None, MGMT),
    row("1.1", "А", MGMT),
    row("1.1.1", "А.1", MGMT),
    row("1.1.2", "А.2", MGMT),
    row("2", None),
    row("2.1", "В"),
    row("2.1.1", "В.1"),
    row("2.1.1.1", "В.1.1"),
    row("2.1.1.2", "В.1.3"),
    row("2.2", "Ш / Щ"),
    row("2.2.1", "Щ.1"),
    row("2.2.2", "Щ.2"),
    row("2.2.3", "Щ.4"),
    row("2.2.3.1", "Щ.4.1"),
    row("2.3", "Д.2–Д.6"),
    row("2.3.1", "Д.2"),
    row("2.3.2", "Д.6"),
    row("2.3.3", "Д.9*"),
    row("2.4", "вид бизнеса"),
    row("2.5", "—"),
    row("2.5.1", "С.6"),
    row("2.5.2", "Ф.1"),
    row("3", None, SUPPORT),
    row("3.1", "Ч / Ц.4", SUPPORT),
]
# занятые буквы: А, В, Д, С, Ф, Ц, Ч, Ш, Щ — первая свободная Б, затем Г


async def setup(client: httpx.AsyncClient) -> None:
    await login(client, "admin")
    r = await upload(client, make_process_xlsx(ROWS))
    assert r.status_code == 201, r.text


async def upload_mc(client: httpx.AsyncClient, rows: list[list[Any]]) -> None:
    r = await client.post(
        f"{API}/imports/processes",
        files={"file": ("p.xlsx", make_process_xlsx(rows), XLSX)},
        headers=MC,
    )
    assert r.status_code == 201, r.text


async def suggested(client: httpx.AsyncClient, parent: str | None) -> tuple[str, str | None]:
    r = await next_number(client, parent)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()["number"], r.json()["map_code"]


async def counts(db: AsyncSession) -> tuple[int, int, int]:
    """Процессы, версии правок и записи журнала — проверка «ничего не записано»."""
    out = []
    for model in (Process, ProcessEdit, ChangeLog):
        out.append(int(await db.scalar(select(func.count()).select_from(model)) or 0))
    await db.commit()
    return out[0], out[1], out[2]


# --- подсказка ------------------------------------------------------------------------------


async def test_next_number_suggests_map_code(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    expected = {
        "2": ("2.6", "Б"),  # процесс в типе — первая свободная буква
        "1": ("1.2", "Б"),
        "1.1": ("1.1.3", "А.3"),  # код родителя по схеме
        "2.1.1": ("2.1.1.3", "В.1.4"),  # после наибольшего занятого, а не по номеру
        "2.1.1.1": ("2.1.1.1.1", "В.1.1.1"),
        "2.2": ("2.2.4", "Щ.5"),  # «Ш / Щ» — префикс по кодам детей
        "2.3": ("2.3.4", "Д.10"),  # «Д.2–Д.6» — префикс Д, «Д.9*» занимает 9
        "2.4": ("2.4.1", None),  # «вид бизнеса» без детей — вручную
        "2.5": ("2.5.3", None),  # у детей разные префиксы — вручную
        "3.1": ("3.1.1", None),  # «Ч / Ц.4» без детей
    }
    for parent, value in expected.items():
        assert await suggested(client, parent) == value, parent
    assert await suggested(client, None) == ("4", None)  # новый тип — без буквы
    await relogin(client, "viewer")  # чтение — любой роли
    assert await suggested(client, "2") == ("2.6", "Б")

    # контур без буквенных кодов (УК): код не подставляется
    await relogin(client, "admin")
    await upload_mc(client, [row("1", None), row("1.1", None), row("1.1.1", None)])
    for parent in ("1", "1.1"):
        r = await client.get(f"{API}/processes/next-number", params={"parent": parent}, headers=MC)
        assert r.status_code == 200 and r.json()["map_code"] is None, parent


async def test_other_contour_codes_ignored(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await setup(client)
    # в УК свои коды: Б, Г, А.7 — подсказки Застройщика их не видят
    await upload_mc(client, [row("1", None), row("1.1", "Б"), row("1.2", "Г"), row("1.3", "А.7")])
    assert await suggested(client, "2") == ("2.6", "Б")
    assert await suggested(client, "1.1") == ("1.1.3", "А.3")
    r = await client.get(f"{API}/processes/next-number", params={"parent": "1"}, headers=MC)
    assert r.json() == {"parent_number": "1", "number": "1.4", "map_code": "В"}
    # код Застройщика в УК не занят и наоборот
    r = await create(client, {"parent_number": "1", "name": "Синт-процесс", "map_code": "А"}, MC)
    assert r.status_code == 201, r.text
    r = await create(client, {"parent_number": "2", "name": "Синт-процесс", "map_code": "Г"})
    assert r.status_code == 201, r.text
    assert (await patch(client, "1.1", {"map_code": "А.7"})).status_code == 200


# --- создание -------------------------------------------------------------------------------


async def test_create_map_code_absent_explicit_null(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    # поля нет — код по родителю: процесс в типе, затем его подпроцесс
    r = await create(client, {"parent_number": "2", "name": "Синт-процесс"})
    assert r.status_code == 201, r.text
    assert (r.json()["number"], r.json()["map_code"]) == ("2.6", "Б")
    codes = [h for h in await history(client, "2.6") if h["field"] == "map_code"]
    assert [(h["version"], h["old_value"], h["new_value"]) for h in codes] == [(1, None, "Б")]
    r = await create(client, {"parent_number": "2.6", "name": "Синт-подпроцесс"})
    assert (r.json()["number"], r.json()["map_code"]) == ("2.6.1", "Б.1")
    r = await create(client, {"parent_number": "2", "name": "Синт-процесс"})
    assert (r.json()["number"], r.json()["map_code"]) == ("2.7", "Г")
    r = await create(client, {"parent_number": "2.3", "name": "Синт-процесс"})
    assert (r.json()["number"], r.json()["map_code"]) == ("2.3.4", "Д.10")
    # префикс не определяется и новый тип — без кода
    r = await create(client, {"parent_number": "2.4", "name": "Синт-процесс"})
    assert (r.json()["number"], r.json()["map_code"]) == ("2.4.1", None)
    assert "map_code" not in {h["field"] for h in await history(client, "2.4.1")}
    r = await create(client, {"name": "Синт-тип"})
    assert (r.json()["number"], r.json()["map_code"]) == ("4", None)
    # введённый номер — код всё равно по родителю
    r = await create(client, {"number": "1.1.9", "name": "Синт-процесс"})
    assert (r.json()["number"], r.json()["map_code"]) == ("1.1.9", "А.3")

    # поле есть — значение пользователя: строка (trim), null, пустая строка
    r = await create(client, {"parent_number": "1.1", "name": "Синт-процесс", "map_code": " А.9 "})
    assert r.status_code == 201 and r.json()["map_code"] == "А.9"
    r = await create(client, {"parent_number": "1.1", "name": "Синт", "map_code": "Синт-код"})
    assert r.status_code == 201 and r.json()["map_code"] == "Синт-код"
    for value in (None, ""):
        r = await create(client, {"parent_number": "1.1", "name": "Синт", "map_code": value})
        assert r.status_code == 201 and r.json()["map_code"] is None, value
    # нестандартный код может повторяться
    r = await create(client, {"parent_number": "2", "name": "Синт", "map_code": "вид бизнеса"})
    assert r.status_code == 201 and r.json()["map_code"] == "вид бизнеса"

    # дубль кода по схеме — 409, ничего не записано
    before = await counts(db)
    for code, owner in (("А.1", "1.1.1"), ("Б", "2.6"), (" В.1.3 ", "2.1.1.2"), ("А.9", "1.1.10")):
        r = await create(client, {"parent_number": "1.1", "name": "Синт", "map_code": code})
        assert r.status_code == 409, (code, r.text)
        assert r.json()["detail"] == f"Код {code.strip()} уже у процесса {owner}"
        assert r.headers["cache-control"] == "no-store"
    assert await counts(db) == before


async def test_create_without_code_in_contour_without_index_codes(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Контур без кодов по схеме (как УК): поля map_code нет — процесс создаётся без кода;
    нестандартные коды («вид бизнеса», «Блок Б») буквенный режим не включают."""
    await login(client, "admin")
    rows = [row("1", None), row("1.1", "вид бизнеса"), row("1.1.1", None), row("1.2", "Блок Б")]
    await upload_mc(client, rows)
    for parent, number in (("1", "1.3"), ("1.1", "1.1.2"), ("1.1.1", "1.1.1.1")):
        r = await create(client, {"parent_number": parent, "name": "Синт-процесс"}, MC)
        assert r.status_code == 201, (parent, r.text)
        assert (r.json()["number"], r.json()["map_code"]) == (number, None)


async def test_long_parent_code_no_suggestion(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    """Подсказка длиннее столбца map_code (100) не подставляется: создание — без кода, не 500."""
    await setup(client)
    long_code = "А" + ".1" * 49  # код по схеме, 99 символов
    assert (await patch(client, "1.1.2", {"map_code": long_code})).status_code == 200
    assert await suggested(client, "1.1.2") == ("1.1.2.1", None)
    r = await create(client, {"parent_number": "1.1.2", "name": "Синт-процесс"})
    assert r.status_code == 201, r.text
    assert (r.json()["number"], r.json()["map_code"]) == ("1.1.2.1", None)


async def test_patch_map_code_unique(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await setup(client)
    before = await counts(db)
    r = await patch(client, "2.1", {"map_code": "А", "note": "Синт-заметка"})
    assert r.status_code == 409 and r.json()["detail"] == "Код А уже у процесса 1.1"
    r = await patch(client, "2.4", {"map_code": "Щ.4.1"})
    assert r.status_code == 409 and r.json()["detail"] == "Код Щ.4.1 уже у процесса 2.2.3.1"
    assert await counts(db) == before
    assert (await get_process(client, "2.1"))["map_code"] == "В"
    # нестандартный дубль, тот же код, свободный код по схеме — можно
    assert (await patch(client, "2.4", {"map_code": "Ш / Щ"})).status_code == 200
    assert (await patch(client, "2.5", {"map_code": "вид бизнеса"})).status_code == 200
    assert (await patch(client, "1.1", {"map_code": " А "})).status_code == 200
    r = await patch(client, "2.1", {"map_code": "Б.5"})
    assert r.status_code == 200 and r.json()["map_code"] == "Б.5"
    # освободившийся код занимается
    assert (await patch(client, "2.2", {"map_code": "В"})).status_code == 200
    # процесс с повтором из файла правится без смены кода
    await upload(client, make_process_xlsx([row("1", None), row("1.1", "А"), row("1.2", "А")]),
                 confirm=True)  # fmt: skip
    assert (await patch(client, "1.2", {"map_code": "А", "note": "x"})).status_code == 200
    assert (await patch(client, "1.2", {"map_code": "А.1"})).status_code == 200
    assert (await patch(client, "1.1", {"map_code": "А.1"})).status_code == 409


async def concurrent_creates(
    client: httpx.AsyncClient, engine: AsyncEngine, bodies: list[dict[str, Any]]
) -> list[httpx.Response]:
    """Создания стартуют, пока другой сеанс держит блокировку перечня Застройщика: все ждут
    её и идут по очереди после освобождения."""
    async with engine.connect() as conn:
        await conn.execute(select(func.pg_advisory_xact_lock(func.hashtext("process:developer"))))
        tasks = [asyncio.create_task(create(client, body)) for body in bodies]
        await asyncio.sleep(0.5)
        assert not any(t.done() for t in tasks)
        await conn.rollback()
    return [await asyncio.wait_for(t, 30) for t in tasks]


async def test_concurrent_creates_get_distinct_codes(
    client: httpx.AsyncClient, users: dict[str, str], engine: AsyncEngine
) -> None:
    """Оба создания ждут блокировку перечня контура и считают код после неё: дубля нет."""
    await setup(client)
    for parent in ("2", "1.1"):
        body = {"parent_number": parent, "name": "Синт"}
        done = await concurrent_creates(client, engine, [body, body])
        assert [r.status_code for r in done] == [201, 201], [r.text for r in done]
        got = sorted((r.json()["number"], r.json()["map_code"]) for r in done)
        assert got == (
            [("2.6", "Б"), ("2.7", "Г")] if parent == "2" else [("1.1.3", "А.3"), ("1.1.4", "А.4")]
        )


async def test_concurrent_creates_same_explicit_code(
    client: httpx.AsyncClient, users: dict[str, str], engine: AsyncEngine, db: AsyncSession
) -> None:
    """Два создания с одним введённым кодом по схеме: второе после блокировки видит первое —
    409, записан один процесс."""
    await setup(client)
    body = {"parent_number": "2", "name": "Синт-процесс", "map_code": "Б"}
    done = await concurrent_creates(client, engine, [body, body])
    done.sort(key=lambda r: r.status_code)
    assert [r.status_code for r in done] == [201, 409], [r.text for r in done]
    created = done[0].json()["number"]
    assert done[1].json()["detail"] == f"Код Б уже у процесса {created}"
    found = await db.execute(
        select(Process.number).where(Process.contour == "developer", Process.map_code == "Б")
    )
    assert list(found.scalars()) == [created]
    assert len(await numbers(client)) == len(ROWS) + 1


# --- загрузка Excel -------------------------------------------------------------------------


async def test_import_duplicate_index_codes_warn(
    client: httpx.AsyncClient, users: dict[str, str]
) -> None:
    await login(client, "admin")
    rows = [
        row("1", None),
        row("1.1", "А"),
        row("1.2", "А"),
        row("1.3", " А "),
        row("2", "вид бизнеса"),
        row("2.1", "вид бизнеса"),  # нестандартный код — без предупреждения
        row("2.2", "Д.9*"),
        row("2.3", "Д.9*"),
        row("2.4", "В.1"),
        row("2.5", "В.1"),
    ]
    data = make_process_xlsx(rows)
    msg = "Код по схеме повторяется: тот же код у процесса {} — значение принято"
    warnings = [
        {"row": 7, "number": "1.2", "field": "map_code", "error": msg.format("1.1")},
        {"row": 8, "number": "1.3", "field": "map_code", "error": msg.format("1.1")},
        {"row": 14, "number": "2.5", "field": "map_code", "error": msg.format("2.4")},
    ]
    r = await preview(client, data)
    assert r.status_code == 200, r.text
    assert r.json()["report"]["warnings"] == warnings
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    assert r.json()["report"]["warnings"] == warnings
    assert len(await numbers(client)) == 10
    for number, code in (("1.2", "А"), ("1.3", "А"), ("2.5", "В.1"), ("2.1", "вид бизнеса")):
        assert (await get_process(client, number))["map_code"] == code
