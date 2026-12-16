"""Файл связки управленческих и юридических должностей (спринт 29): шаблон и загрузка.

Данные синтетические: юрлица «ООО «Синт-N»», должности «Синт-…», ФИО — маркер
«Синт-Сотрудник NNN» (в шаблон не попадает). Связь и содержание ДИ задаются прямо в БД
(PATCH — Task 3)."""

import io
from decimal import Decimal
from typing import Any

import httpx
from openpyxl import Workbook, load_workbook
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import LegalImport, LegalPosition, OrgImport, OrgRow
from app.domain.reference import make_key
from tests.api.test_requests import login

API = "/api/v1"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
FIO = "Синт-Сотрудник "
LEAD = "Руководство департамента"
E1, E2, E3 = "ООО «Синт-1»", "ООО «Синт-2»", "ООО «Синт-3»"
HEADERS = [
    "Ключ",
    "Департамент",
    "Блок / направление",
    "Управленческая должность",
    "Юридическое лицо",
    "Подразделение (юр.)",
    "Должность (юр.)",
    "Количество ставок",
]

A = make_key("Деп 1", "Блок 1", "Синт-Начальник")
B = make_key("Деп 1", "Блок 1", "Синт-Специалист")
C = make_key("Деп 2", "", "Синт-Директор")
ORG = [
    ("Деп 1", "Блок 1", "Синт-Начальник"),
    ("Деп 1", "Блок 1", "Синт-Специалист"),
    ("Деп 1", "Блок 1", "Синт-Начальник"),  # второй сотрудник той же должности
    ("Деп 2", "", "Синт-Директор"),
]
# слитая должность: пустой и буквальный «Руководство департамента» — одна должность
M_LEAD = make_key("Деп 3", LEAD, "Синт-Помощник")
M_EMPTY = make_key("Деп 3", "", "Синт-Помощник")
MERGED = [("Деп 3", LEAD, "Синт-Помощник"), ("Деп 3", "", "Синт-Помощник")]


async def add_org(
    db: AsyncSession, rows: list[tuple[str, str, str]], contour: str = "developer"
) -> None:
    imp = OrgImport(contour=contour, file_name="synthetic.xlsx", rows_count=len(rows))
    db.add(imp)
    await db.flush()
    for n, (dep, block, pos) in enumerate(rows, start=1):
        db.add(
            OrgRow(
                import_id=imp.id,
                row_no=n,
                department=dep,
                block=block or None,
                position_raw=pos,
                position_norm=pos,
                key=make_key(dep, block, pos),
                fio=f"{FIO}{n:03d}",
            )
        )
    await db.commit()


async def add_legal(
    db: AsyncSession,
    legal_entity: str,
    name: str,
    management_key: str | None = None,
    rate: str | None = None,
    *,
    source: str = "file",
    is_active: bool = True,
    contour: str = "developer",
    functions: str | None = None,
) -> LegalPosition:
    lp = LegalPosition(
        contour=contour,
        legal_entity=legal_entity,
        subdivision="",
        name=name,
        rate=Decimal(rate) if rate is not None else None,
        source=source,
        is_active=is_active,
        management_key=management_key,
        functions=functions,
    )
    db.add(lp)
    await db.commit()
    return lp


def link_xlsx(rows: list[list[Any]]) -> bytes:
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.title = "Связка"
    ws.append(HEADERS)
    for row in rows:
        ws.append(row)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def row(key: str | None, legal_entity: str, name: str, rate: Any = 1, **kw: str) -> list[Any]:
    """Строка файла: ключ, понятные столбцы управленческой (department, block, management),
    юрлицо, подразделение, юр. должность, ставки."""
    return [
        key,
        kw.get("department"),
        kw.get("block"),
        kw.get("management"),
        legal_entity,
        kw.get("subdivision"),
        name,
        rate,
    ]


async def upload(
    client: httpx.AsyncClient, data: bytes, headers: dict[str, str] | None = None
) -> httpx.Response:
    return await client.post(
        f"{API}/legal/imports",
        files={"file": ("svyazka.xlsx", data, XLSX)},
        headers=headers or {},
    )


async def template(
    client: httpx.AsyncClient, headers: dict[str, str] | None = None
) -> httpx.Response:
    return await client.get(f"{API}/legal/imports/template.xlsx", headers=headers or {})


async def positions(db: AsyncSession, contour: str = "developer") -> dict[str, LegalPosition]:
    db.expire_all()
    rows = await db.execute(select(LegalPosition).where(LegalPosition.contour == contour))
    return {f"{p.legal_entity}/{p.name}": p for p in rows.scalars()}


async def test_template_roundtrip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    await add_legal(db, E2, "Синт-Инженер", A, "0.5")
    await add_legal(db, E1, "Синт-Инженер", A, "1")
    await add_legal(db, E1, "Синт-Техник")
    await add_legal(db, E3, "Синт-Неактивный", B, is_active=False)  # в шаблон не попадает
    await login(client, "admin")

    r = await template(client)
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == XLSX
    assert "attachment" in r.headers["content-disposition"]
    wb = load_workbook(io.BytesIO(r.content))
    ws = wb.active
    assert ws is not None
    assert ws.column_dimensions["A"].hidden is True
    values = [list(v) for v in ws.iter_rows(values_only=True)]
    assert values[0] == HEADERS
    assert values[1:] == [
        [A, "Деп 1", "Блок 1", "Синт-Начальник", E1, None, "Синт-Инженер", 1],
        [A, "Деп 1", "Блок 1", "Синт-Начальник", E2, None, "Синт-Инженер", 0.5],
        [B, "Деп 1", "Блок 1", "Синт-Специалист", None, None, None, None],
        [C, "Деп 2", LEAD, "Синт-Директор", None, None, None, None],
        [None, None, None, None, E1, None, "Синт-Техник", None],
    ]
    # ФИО в шаблоне нет
    assert not any(FIO.strip() in str(v) for line in values for v in line if v is not None)

    r = await upload(client, r.content)
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report == {
        "added": 0,
        "updated": 0,
        "deactivated": 0,
        "links_changed": 0,
        "duplicates": 0,
        "management_only": 2,
        "not_found": [],
        "conflicts": [],
        "key_mismatch": [],
    }
    by = await positions(db)
    assert by[f"{E3}/Синт-Неактивный"].is_active is False


async def test_template_stale_link_roundtrip(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Перезагрузка оргструктуры убрала связанные должности: шаблон показывает прежнюю связь
    (понятные столбцы из ключа), его загрузка без правок связь не снимает — строки в
    not_found (R8). Другой ключ или пустые столбцы — связь снимается (файл главный)."""
    await add_org(db, ORG)
    await add_legal(db, E1, "Синт-Инженер", A, "1")
    await add_legal(db, E1, "Синт-Техник", C, "1")
    await add_org(db, [("Деп 1", "Блок 1", "Синт-Специалист")])  # без А и В
    await login(client, "admin")

    r = await template(client)
    assert r.status_code == 200, r.text
    values = [list(v) for v in _rows(r)]
    assert values[1:] == [
        [B, "Деп 1", "Блок 1", "Синт-Специалист", None, None, None, None],
        [A, "Деп 1", "Блок 1", "Синт-Начальник", E1, None, "Синт-Инженер", 1],
        [C, "Деп 2", LEAD, "Синт-Директор", E1, None, "Синт-Техник", 1],
    ]
    r = await upload(client, r.content)
    assert r.status_code == 201, r.text
    assert r.json()["report"] == {
        "added": 0,
        "updated": 0,
        "deactivated": 0,
        "links_changed": 0,
        "duplicates": 0,
        "management_only": 1,
        "not_found": [3, 4],
        "conflicts": [],
        "key_mismatch": [],
    }
    by = await positions(db)
    assert by[f"{E1}/Синт-Инженер"].management_key == A
    assert by[f"{E1}/Синт-Техник"].management_key == C

    data = link_xlsx(
        [row(None, E1, "Синт-Инженер", 1), row("Деп 0||Синт-Старый", E1, "Синт-Техник", 1)]
    )
    r = await upload(client, data)
    report = r.json()["report"]
    assert report["links_changed"] == 2 and report["not_found"] == [3]
    by = await positions(db)
    assert by[f"{E1}/Синт-Инженер"].management_key is None
    assert by[f"{E1}/Синт-Техник"].management_key is None


async def test_import_sheet_detection(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Лист с одной ячейкой «Департамент» перед листом данных не перехватывает разбор."""
    await add_org(db, ORG)
    wb = Workbook()
    note = wb.active
    assert note is not None
    note.title = "Справка"
    note.append(["Департамент"])
    note.append(["Синт-пояснение"])
    ws = wb.create_sheet("Данные")
    ws.append(["Синт-заголовок файла"])
    ws.append(HEADERS)
    ws.append(row(A, E1, "Синт-Инженер", 1))
    buf = io.BytesIO()
    wb.save(buf)
    await login(client, "admin")
    r = await upload(client, buf.getvalue())
    assert r.status_code == 201, r.text
    assert r.json()["report"]["added"] == 1 and r.json()["report"]["not_found"] == []
    assert (await positions(db))[f"{E1}/Синт-Инженер"].management_key == A


async def test_import_one_to_many(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    await login(client, "admin")
    data = link_xlsx(
        [
            row(A, E1, "Синт-Инженер", "1"),
            row(A, E2, "Синт-Инженер", 0.5, subdivision="Синт-Отдел"),
            row(A, E3, "Синт-Инженер", None),
        ]
    )
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["added"] == 3 and report["updated"] == 0 and report["links_changed"] == 0
    by = await positions(db)
    assert {k: p.management_key for k, p in by.items()} == {
        f"{E1}/Синт-Инженер": A,
        f"{E2}/Синт-Инженер": A,
        f"{E3}/Синт-Инженер": A,
    }
    assert by[f"{E2}/Синт-Инженер"].subdivision == "Синт-Отдел"
    assert by[f"{E2}/Синт-Инженер"].rate == Decimal("0.5")
    assert by[f"{E3}/Синт-Инженер"].rate is None
    assert {p.source for p in by.values()} == {"file"}
    imp = (await db.execute(select(LegalImport))).scalar_one()
    assert (imp.contour, imp.file_name, imp.rows_count) == ("developer", "svyazka.xlsx", 3)
    assert imp.uploaded_by is not None


async def test_import_matching(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG + MERGED + [("Деп 4", "", "Синт-Руководитель")])
    await login(client, "admin")
    spec = {"department": "Деп 1", "block": "Блок 1", "management": "Синт-Специалист"}
    data = link_xlsx(
        [
            row(A, E1, "Синт-1"),  # 2: ключ без понятных столбцов
            row(None, E1, "Синт-2", **spec),  # 3: понятные столбцы без ключа
            row(A, E1, "Синт-3", **spec),  # 4: ключ А, понятные столбцы Б -> по ключу
            row(None, E1, "Синт-4", department="Деп 9", management="Синт-Нет"),  # 5
            row(M_EMPTY, E1, "Синт-5"),  # 6: ключ второй строки слитой должности
            # 7: «Руководство департамента» = пустой блок оргструктуры
            row(None, E1, "Синт-6", department="Деп 4", block=LEAD, management="Синт-Руководитель"),
            row("Деп 0||Синт-Старый", E1, "Синт-7"),  # 8: ключа нет в оргструктуре
            row(M_LEAD, E1, "Синт-8", department="Деп 3", block="", management="Синт-Помощник"),
        ]
    )
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["added"] == 8
    assert report["not_found"] == [5, 8]
    assert report["key_mismatch"] == [4]
    assert report["conflicts"] == []
    by = await positions(db)
    assert {k.split("/")[1]: p.management_key for k, p in by.items()} == {
        "Синт-1": A,
        "Синт-2": B,
        "Синт-3": A,
        "Синт-4": None,
        "Синт-5": M_EMPTY,
        "Синт-6": make_key("Деп 4", "", "Синт-Руководитель"),
        "Синт-7": None,
        "Синт-8": M_LEAD,  # понятные столбцы — та же слитая должность, не расхождение
    }


async def test_import_file_is_master(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    lp = await add_legal(db, E1, "Синт-Инженер", A, "1", functions="Синт-функции")
    lp.requirements = "Синт-требования"
    await db.commit()
    await login(client, "admin")
    r = await upload(client, link_xlsx([row(None, E1, "Синт-Инженер", 1)]))
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["links_changed"] == 1 and report["updated"] == 1 and report["added"] == 0
    assert report["not_found"] == []
    p = (await positions(db))[f"{E1}/Синт-Инженер"]
    assert p.management_key is None
    assert (p.functions, p.requirements) == ("Синт-функции", "Синт-требования")

    # обратно: связь из файла снова задаётся
    r = await upload(client, link_xlsx([row(A, E1, "Синт-Инженер", 1)]))
    assert r.json()["report"]["links_changed"] == 1
    assert (await positions(db))[f"{E1}/Синт-Инженер"].management_key == A


async def test_import_sibling_key_is_same_link(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, MERGED)
    await add_legal(db, E1, "Синт-Инженер", M_LEAD, "1")
    await login(client, "admin")
    r = await upload(client, link_xlsx([row(M_EMPTY, E1, "Синт-Инженер", 1)]))
    report = r.json()["report"]
    assert report["links_changed"] == 0 and report["updated"] == 0
    assert (await positions(db))[f"{E1}/Синт-Инженер"].management_key == M_LEAD


async def test_import_duplicates_and_conflicts(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG + MERGED)
    await login(client, "admin")
    data = link_xlsx(
        [
            row(A, E1, "Синт-Инженер", 1),  # 2
            row(A, E1, "Синт-Инженер", "0,5"),  # 3: повтор с той же управленческой
            row(B, E1, "Синт-Техник", 1),  # 4
            row(A, E1, "Синт-Техник", 1),  # 5: та же юр. должность, другая управленческая
            row(M_LEAD, E1, "Синт-Мастер", 1),  # 6
            row(M_EMPTY, E1, "Синт-Мастер", 1),  # 7: ключ-брат — та же должность, повтор
        ]
    )
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["added"] == 3
    assert report["duplicates"] == 2
    assert report["conflicts"] == [5]
    by = await positions(db)
    assert by[f"{E1}/Синт-Инженер"].rate == Decimal("1.5")
    assert by[f"{E1}/Синт-Техник"].management_key == B
    assert by[f"{E1}/Синт-Техник"].rate == Decimal("1")
    assert by[f"{E1}/Синт-Мастер"].rate == Decimal("2")


async def test_import_deactivate_keeps_manual(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await add_org(db, ORG)
    await add_legal(db, E1, "Синт-Инженер", A, "1")
    await add_legal(db, E1, "Синт-Техник", A, "1")  # нет в файле -> неактивна
    await add_legal(db, E1, "Синт-Мастер", source="manual")  # ручная, нет в файле
    await add_legal(db, E1, "Синт-Ручной", B, "1", source="manual")  # ручная, есть в файле
    await add_legal(db, E1, "Синт-Прежний", is_active=False)  # снова в файле -> активна
    await login(client, "admin")
    data = link_xlsx(
        [
            row(A, E1, "Синт-Инженер", 1),
            row(B, E1, "Синт-Ручной", 2),
            row(None, E1, "Синт-Прежний", None),
        ]
    )
    r = await upload(client, data)
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["deactivated"] == 1
    assert report["updated"] == 2 and report["added"] == 0 and report["links_changed"] == 0
    by = await positions(db)
    assert by[f"{E1}/Синт-Техник"].is_active is False
    assert by[f"{E1}/Синт-Техник"].management_key == A
    assert by[f"{E1}/Синт-Мастер"].is_active is True
    manual = by[f"{E1}/Синт-Ручной"]
    assert (manual.source, manual.rate, manual.is_active) == ("manual", Decimal("2"), True)
    assert by[f"{E1}/Синт-Прежний"].is_active is True
    assert by[f"{E1}/Синт-Инженер"].is_active is True


async def test_import_rejects_bad_files(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    r = await client.post(
        f"{API}/legal/imports", files={"file": ("svyazka.csv", b"a;b", "text/csv")}
    )
    assert r.status_code == 400
    wb = Workbook()
    ws = wb.active
    assert ws is not None
    ws.append(["Ключ", "Юридическое лицо", "Количество ставок"])
    buf = io.BytesIO()
    wb.save(buf)
    r = await upload(client, buf.getvalue())
    assert r.status_code == 422
    assert "«Должность (юр.)»" in r.json()["detail"]
    assert (await db.execute(select(LegalImport))).first() is None


async def test_import_roles_and_contour(
    client: httpx.AsyncClient,
    users: dict[str, str],
    contour_users: dict[str, Any],
    db: AsyncSession,
) -> None:
    data = link_xlsx([row(None, E1, "Синт-Инженер МК", 1)])
    assert (await upload(client, data)).status_code == 401
    assert (await template(client)).status_code == 401
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        assert (await upload(client, data)).status_code == 403, role
        # шаблон связки — без ФИО (подразделения и должности): гость читает (ADR-22)
        assert (await template(client)).status_code == 200, role
        await client.post(f"{API}/auth/logout")
    await login(client, "mc_viewer")
    assert (await upload(client, data, {"X-Contour": "mc"})).status_code == 403
    await client.post(f"{API}/auth/logout")

    await add_org(db, ORG, contour="mc")
    await login(client, "mc_admin")
    mc = {"X-Contour": "mc"}
    assert (await upload(client, data, {"X-Contour": "developer"})).status_code == 403
    r = await upload(client, link_xlsx([row(A, E1, "Синт-Инженер МК", 1)]), mc)
    assert r.status_code == 201, r.text
    assert r.json()["report"]["added"] == 1
    assert "Синт-Инженер МК" in str(_rows(await template(client, mc)))
    await client.post(f"{API}/auth/logout")

    # контур developer: данных mc нет ни в шаблоне, ни в загрузке
    await login(client, "admin")
    r = await template(client, {"X-Contour": "developer"})
    assert r.status_code == 200
    assert "Синт-Инженер МК" not in str(_rows(r))
    # в developer нет оргструктуры: ключ mc не найден, должность mc не деактивируется
    r = await upload(client, link_xlsx([row(A, E1, "Синт-Техник", 1)]))
    assert r.status_code == 201, r.text
    report = r.json()["report"]
    assert report["added"] == 1 and report["deactivated"] == 0 and report["not_found"] == [2]
    mc_pos = (await positions(db, "mc"))[f"{E1}/Синт-Инженер МК"]
    assert mc_pos.is_active is True and mc_pos.management_key == A
    assert list(await positions(db)) == [f"{E1}/Синт-Техник"]


def _rows(r: httpx.Response) -> list[tuple[Any, ...]]:
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws is not None
    return list(ws.iter_rows(values_only=True))
