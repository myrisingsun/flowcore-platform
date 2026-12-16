"""Профиль должности (спринт 9): требования и процессы из ФМ, обратная связь, уточнение."""

import io
import json
from pathlib import Path

import httpx
import pytest
from openpyxl import Workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import ChangeLog, FmRowProcess, OrgImport, OrgRow
from app.services.seed import load_seed
from tests.api.conftest import PASSWORD
from tests.conftest import SEED_DIR
from tests.fixtures.process_forms import make_process_xlsx

API = "/api/v1"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FIO_MARK = "Синт-Сотрудник "
CEO = "Акционер|Руководство|CEO"  # единственная должность seed на строке ФМ 1
ROW2_KEY = "Управление делами акционера|Отдел развития и инвестиций|Инвестиционный менеджер"

PROCESSES_1 = (
    "Владеет:\n1.1. Стратегическое управление\n\n"
    "Участвует:\n2.1. Девелопмент\n3.1.\n1.1 повтор\n9.9.9 Нет в перечне"
)
PROCESSES_2 = "2.1.1, 2.1.2 [уточнить]\nВладелец 2.1"


def make_fm(texts: dict[int, str | None]) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Функциональная матрица"
    ws.append(["Функциональная матрица (синтетика)"])
    ws.append([])
    ws.append(
        ["№ п/п", "Дирекция", "Отдел", "Группа", "Должность", "Фамилия, имя сотрудника",
         "Функционал", "Требования к должности", "Бизнес-процессы", "Драйвер численности"]
    )  # fmt: skip
    for n, text in texts.items():
        ws.append([n, "Дирекция", "Отдел", "-", "Должность", f"{FIO_MARK}{n:03d}",
                   f"Функции {n}", f"Требования {n}", text, "Драйвер"])  # fmt: skip
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


FM = {1: PROCESSES_1, 2: PROCESSES_2, 999: None}


async def login(client: httpx.AsyncClient, role: str) -> None:
    await client.post(f"{API}/auth/logout")
    r = await client.post(f"{API}/auth/login", json={"login": role, "password": PASSWORD})
    assert r.status_code == 200


async def upload_fm(client: httpx.AsyncClient, data: bytes) -> httpx.Response:
    r = await client.post(f"{API}/imports/fm", files={"file": ("fm.xlsx", data, XLSX)})
    assert r.status_code == 201, r.text
    assert FIO_MARK not in r.text
    return r


async def upload_processes(client: httpx.AsyncClient) -> None:
    r = await client.post(
        f"{API}/imports/processes", files={"file": ("bp.xlsx", make_process_xlsx(), XLSX)}
    )
    assert r.status_code == 201, r.text


@pytest.fixture
async def seeded(db: AsyncSession, users: dict[str, str]) -> None:
    await load_seed(db, Path(SEED_DIR))


async def test_import_report_links(client: httpx.AsyncClient, seeded: None) -> None:
    await login(client, "admin")
    await upload_processes(client)
    body = (await upload_fm(client, make_fm(FM))).json()
    assert (body["rows_count"], body["matched"], body["unmatched"]) == (3, 2, 1)
    assert (body["links_total"], body["links_owner"], body["links_participant"]) == (7, 2, 5)
    assert body["unmatched_processes"] == ["9.9.9"]


async def test_without_process_list_all_unmatched_links_kept(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
) -> None:
    await login(client, "admin")
    body = (await upload_fm(client, make_fm(FM))).json()
    assert body["links_total"] == 7
    assert body["unmatched_processes"] == ["1.1", "2.1", "2.1.1", "2.1.2", "3.1", "9.9.9"]
    assert len((await db.execute(select(FmRowProcess))).scalars().all()) == 7
    d = (await client.get(f"{API}/positions/{CEO}")).json()
    assert d["processes"][0] == {
        "number": "1.1",
        "name": None,
        "map_code": None,
        "role": "owner",
        "roles": ["owner"],
    }


async def test_position_profile_and_reverse(client: httpx.AsyncClient, seeded: None) -> None:
    await login(client, "admin")
    await upload_processes(client)
    await upload_fm(client, make_fm(FM))
    await login(client, "viewer")

    r = await client.get(f"{API}/positions/{CEO}")
    assert r.status_code == 200
    d = r.json()
    assert d["fm"]["requirements"] == "Требования 1"
    assert d["fm"]["functions"] == "Функции 1"
    assert d["requirements_note"] is None
    assert d["processes"] == [
        {"number": "1.1", "name": "Стратегическое управление", "map_code": "А", "role": "owner",
         "roles": ["owner"]},
        {"number": "2.1", "name": "Девелопмент", "map_code": "Д", "role": "participant",
         "roles": ["participant"]},
        {"number": "3.1", "name": "Персонал", "map_code": "Ф", "role": "participant",
         "roles": ["participant"]},
        {"number": "9.9.9", "name": None, "map_code": None, "role": "participant",
         "roles": ["participant"]},
    ]  # fmt: skip
    assert FIO_MARK not in r.text

    r = await client.get(f"{API}/processes/2.1./positions")
    assert r.status_code == 200
    items = r.json()
    roles = [i["role"] for i in items]
    assert roles == sorted(roles, key=lambda x: x != "owner")  # владельцы сначала
    assert items[-1] == {
        "key": CEO,
        "name": "CEO",
        "department": items[-1]["department"],
        "block": items[-1]["block"],
        "role": "participant",
    }
    assert ROW2_KEY in {i["key"] for i in items if i["role"] == "owner"}
    assert len(items) == 8  # 7 должностей строки 2 (владеет) + CEO (участвует)

    only_row2 = (await client.get(f"{API}/processes/2.1.1/positions")).json()
    assert {i["role"] for i in only_row2} == {"participant"} and len(only_row2) == 7
    assert (await client.get(f"{API}/processes/7.7/positions")).json() == []


async def test_reimport_rebuilds_links_process_reload_keeps(
    client: httpx.AsyncClient, seeded: None
) -> None:
    await login(client, "admin")
    await upload_processes(client)
    await upload_fm(client, make_fm(FM))
    await upload_fm(client, make_fm({1: "Участвует: 3.1", 2: None}))
    assert (await client.get(f"{API}/processes/2.1/positions")).json() == []
    d = (await client.get(f"{API}/positions/{CEO}")).json()
    assert [(p["number"], p["role"]) for p in d["processes"]] == [("3.1", "participant")]
    await upload_processes(client)  # перезагрузка перечня связи не ломает
    d = (await client.get(f"{API}/positions/{CEO}")).json()
    assert d["processes"][0]["name"] == "Персонал"
    assert [i["key"] for i in (await client.get(f"{API}/processes/3.1/positions")).json()] == [CEO]


async def test_requirements_note_patch_logs_and_roles(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
) -> None:
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        r = await client.patch(f"{API}/positions/{CEO}", json={"requirements_note": "x"})
        assert r.status_code == 403
        r = await client.patch(
            f"{API}/positions/bulk", json={"keys": [CEO], "fields": {"requirements_note": "x"}}
        )
        assert r.status_code == 403

    await login(client, "admin")
    r = await client.patch(f"{API}/positions/{CEO}", json={"requirements_note": " Опыт 5 лет "})
    assert r.status_code == 200, r.text
    assert r.json()["requirements_note"] == "Опыт 5 лет"
    r = await client.patch(
        f"{API}/positions/bulk",
        json={"keys": [CEO, ROW2_KEY], "fields": {"requirements_note": "Опыт 5 лет"}},
    )
    assert r.json() == {"updated": 2, "log_entries": 1}
    assert (await client.patch(f"{API}/positions/{CEO}", json={"requirements_note": "  "})).json()[
        "requirements_note"
    ] is None

    log = (await db.execute(select(ChangeLog).order_by(ChangeLog.id))).scalars().all()
    assert [(x.entity_key, x.field, x.old_value, x.new_value) for x in log] == [
        (CEO, "requirements_note", None, "Опыт 5 лет"),
        (ROW2_KEY, "requirements_note", None, "Опыт 5 лет"),
        (CEO, "requirements_note", "Опыт 5 лет", None),
    ]
    await login(client, "viewer")
    assert (await client.get(f"{API}/positions/{ROW2_KEY}")).json()[
        "requirements_note"
    ] == "Опыт 5 лет"


async def test_position_processes_card_roles(
    client: httpx.AsyncClient, seeded: None, db: AsyncSession
) -> None:
    """Роли из карточки процесса (ADR-15) и матрицы — одна строка на процесс со списком ролей:
    сначала роли карточки, затем матрица; role — роль по матрице (совместимость)."""
    imp = OrgImport(contour="developer", file_name="synthetic.xlsx", rows_count=1)
    db.add(imp)
    await db.flush()
    db.add(
        OrgRow(
            import_id=imp.id,
            row_no=1,
            department="Акционер",
            block="Руководство",
            position_raw="CEO",
            position_norm="CEO",
            key=CEO,
            fio="Синт-Глава А.А.",
        )
    )
    await db.commit()
    await login(client, "admin")
    await upload_processes(client)
    await upload_fm(client, make_fm(FM))
    for number, body in (
        ("1.1", {"owner_key": CEO, "methodologist_key": CEO}),
        ("2.1.1", {"manager_key": CEO}),
    ):
        r = await client.patch(f"{API}/processes/{number}", json=body)
        assert r.status_code == 200, r.text
    await login(client, "viewer")
    d = (await client.get(f"{API}/positions/{CEO}")).json()
    assert [(p["number"], p["roles"], p["role"]) for p in d["processes"]] == [
        ("1.1", ["process_owner", "process_methodologist", "owner"], "owner"),
        ("2.1.1", ["process_manager"], "process_manager"),
        ("2.1", ["participant"], "participant"),
        ("3.1", ["participant"], "participant"),
        ("9.9.9", ["participant"], "participant"),
    ]
    assert "Синт-" not in json.dumps(d, ensure_ascii=False)
    # очищенная роль из списка уходит
    await login(client, "admin")
    r = await client.patch(f"{API}/processes/1.1", json={"owner_key": None})
    assert r.status_code == 200
    d = (await client.get(f"{API}/positions/{CEO}")).json()
    by = {p["number"]: p["roles"] for p in d["processes"]}
    assert by["1.1"] == ["process_methodologist", "owner"]
