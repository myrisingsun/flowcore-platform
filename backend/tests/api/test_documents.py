import io
import re
import time
import zipfile
from datetime import datetime
from typing import Any

import httpx
import openpyxl
import pytest
from docx import Document
from docx.oxml.ns import qn
from docx.table import Table
from PIL import Image
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.documents import TEMPLATES_DIR
from tests.api.test_requests import (
    API,
    FIO,
    add_org_import,
    body,
    case_01,
    case_facts,
    login,
    seeded,  # noqa: F401  (фикстура)
)

MILESTONES = {
    "1": {"name": "Начало СМР", "start": "2027-03-01", "end": "", "phase": "F2"},
    "2": {"name": "Старт продаж", "start": "2027-06-01", "end": "2027-12-01", "phase": "F3"},
}


@pytest.fixture
async def version_id(client: httpx.AsyncClient, seeded: None, db: AsyncSession) -> int:  # noqa: F811
    case = case_01()
    await add_org_import(db, case_facts(case))
    await login(client, "admin")
    for code, value in case["portfolio_params"].items():
        if value is not None:
            r = await client.patch(f"{API}/settings/{code}", json={"value": float(value)})
            assert r.status_code == 200, r.text
    payload = body(
        case["object_params"],
        object_name="ЖК «Тестовый» & Ко",
        milestones=MILESTONES,
        special_conditions="Гостиничный оператор\nПремиальные сервисы",
    )
    rid = (await client.post(f"{API}/requests", json=payload)).json()["id"]
    r = await client.post(f"{API}/requests/{rid}/calculate")
    assert r.status_code == 201, r.text
    assert r.json()["totals"]["delta_units"] == 10
    return int(r.json()["id"])


def open_zip(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        return {i.filename: zf.read(i) for i in zf.infolist()}


def by_suffix(files: dict[str, bytes], appendix: int) -> tuple[str, bytes]:
    (name,) = [n for n in files if f"_Прил. {appendix}_" in n]
    return name, files[name]


def xml_parts(data: bytes) -> dict[str, str]:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        return {
            n: zf.read(n).decode("utf-8", "replace") for n in zf.namelist() if n.endswith(".xml")
        }


def find_table(doc: Any, header: str) -> Table:
    (table,) = [
        t for t in doc.tables if len(t.columns) > 3 and t.rows[0].cells[3].text.startswith(header)
    ]
    return table


async def get_zip(client: httpx.AsyncClient, vid: int, docs: str | None = None) -> httpx.Response:
    params = {"docs": docs} if docs else {}
    return await client.get(f"{API}/versions/{vid}/documents.zip", params=params)


# ---------- пакет ----------


async def test_catalog_and_zip_names(client: httpx.AsyncClient, version_id: int):
    cat = (await client.get(f"{API}/versions/{version_id}/documents/catalog")).json()
    assert [(c["key"], c["kind"]) for c in cat] == [
        ("order", "docx"),
        ("request", "docx"),
        ("result", "xlsx"),
        ("budget", "xlsx"),
    ]
    r = await get_zip(client, version_id)
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    disp = r.headers["content-disposition"]
    assert disp.startswith('attachment; filename="') and "filename*=UTF-8''" in disp
    assert disp.split('filename="')[1].split('"')[0].isascii()
    files = open_zip(r.content)
    assert sorted(files) == sorted(c["filename"] for c in cat)
    year = datetime.now().year
    for n, appendix in ((0, 5), (1, 2), (2, 1), (3, 4)):
        ext = cat[n]["kind"]
        assert cat[n]["filename"] == f"ЧС-{year}-001_Прил. {appendix}_ЖК «Тестовый» & Ко.{ext}"


async def test_zip_selection_and_single_file(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id, "budget,order")).content)
    assert len(files) == 2 and {"Прил. 5", "Прил. 4"} == {
        m for n in files for m in re.findall(r"Прил\. \d", n)
    }
    r = await client.get(f"{API}/versions/{version_id}/documents/request")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith(
        "application/vnd.openxmlformats-officedocument.word"
    )
    assert "filename*=UTF-8''" in r.headers["content-disposition"]
    Document(io.BytesIO(r.content))


async def test_unknown_key_is_422(client: httpx.AsyncClient, version_id: int):
    for docs in ("order,secret", ",", " "):
        r = await client.get(f"{API}/versions/{version_id}/documents.zip", params={"docs": docs})
        assert r.status_code == 422, docs
        assert r.headers["content-type"].startswith("application/problem+json")
    r = await client.get(f"{API}/versions/{version_id}/documents/secret")
    assert r.status_code == 422
    r = await client.get(f"{API}/versions/999999/documents/order")
    assert r.status_code == 404


# ---------- docx ----------


def has_header_image(doc: Any) -> bool:
    return any(
        s.header._element.findall(f".//{qn('w:drawing')}")
        or s.header._element.findall(f".//{qn('w:pict')}")
        for s in doc.sections
    )


async def test_order_docx(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id)).content)
    _, data = by_suffix(files, 5)
    doc = Document(io.BytesIO(data))
    text = "\n".join(p.text for p in doc.paragraphs)
    assert f"ЧС-{datetime.now().year}-001" in text
    assert "ЖК «Тестовый» & Ко" in text
    assert "10 (десять) штатных единиц" in text
    assert not has_header_image(doc)  # логотип прежнего бренда из шаблона убран
    assert not has_header_image(Document(TEMPLATES_DIR / "order_pr5.docx"))
    for name, xml in xml_parts(data).items():
        assert "{{" not in xml and "{%" not in xml and "}}" not in xml, name

    table = find_table(doc, "Числ.")
    rows = [[c.text for c in r.cells] for r in table.rows[1:]]
    body_rows, total = rows[:-1], rows[-1]
    assert body_rows and all(r[1] and r[2] and r[3] != "0" for r in body_rows)
    assert sum(int(r[3]) for r in body_rows) == int(total[3]) == 10  # 378 - 368
    assert total[0] == "ИТОГО"
    by_bu = {r[1] for r in body_rows}
    assert {"Клиентский сервис", "Проектировщики", "Управление и бэк-офис"} <= by_bu

    preview = (await client.get(f"{API}/versions/{version_id}/documents/order/preview")).json()
    assert len(preview["rows"]) == len(body_rows)
    assert preview["totals"]["units"] == int(total[3])
    assert f"{preview['totals']['fte']:.2f}".replace(".", ",") == total[5].replace(" ", "")

    budget_bus = [r.cells[1].text for r in doc.tables[-1].rows[1:-3]]
    assert "Продукт" in budget_bus and all(budget_bus)
    empty_sums = [c.text for r in doc.tables[-1].rows[1:] for c in r.cells[2:]]
    assert not any(empty_sums)


async def test_request_docx(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id)).content)
    _, data = by_suffix(files, 2)
    doc = Document(io.BytesIO(data))
    case = case_01()
    everything = "\n".join(
        [p.text for p in doc.paragraphs]
        + [c.text for t in doc.tables for r in t.rows for c in r.cells]
    )
    assert f"ЧС-{datetime.now().year}-001" in everything
    assert "ЖК «Тестовый» & Ко" in everything
    assert "Синтетический инициатор" in everything
    assert "Гостиничный оператор" in everything and "Премиальные сервисы" in everything
    assert "Начало СМР" in everything and "03.2027" in everything
    assert "06.2027 – 12.2027" in everything
    params_table = next(t for t in doc.tables if t.rows[0].cells[0].text == "Код")
    filled = {
        r.cells[0].text: r.cells[3].text for r in params_table.rows if r.cells[0].text[:1] == "P"
    }
    assert len(filled) == 26
    assert filled["P02"].replace("\u00a0", "").replace(",", ".") == str(
        case["object_params"]["P02"]
    )
    assert all(filled[c] != "" for c in case["object_params"] if c in filled and c != "P11")
    assert not has_header_image(doc)
    for name, xml in xml_parts(data).items():
        assert "{{" not in xml and "{%" not in xml, name


# ---------- xlsx ----------


def formulas(wb: Any) -> dict[tuple[str, str], str]:
    return {
        (ws.title, c.coordinate): c.value
        for ws in wb
        for row in ws.iter_rows()
        for c in row
        if isinstance(c.value, str) and c.value.startswith("=") and c.data_type == "f"
    }


async def test_budget_keeps_template_formulas(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id)).content)
    _, data = by_suffix(files, 4)
    tpl = openpyxl.load_workbook(TEMPLATES_DIR / "budget_pr4.xlsx")
    out = openpyxl.load_workbook(io.BytesIO(data))
    tpl_f, out_f = formulas(tpl), formulas(out)
    assert len(tpl_f) > 1000
    assert out_f == tpl_f  # ни одна формула не потеряна и не превращена в значение
    for ws_t in tpl:
        v_t = ws_t.data_validations.dataValidation
        v_o = out[ws_t.title].data_validations.dataValidation
        assert [(str(v.sqref), v.formula1) for v in v_t] == [
            (str(v.sqref), v.formula1) for v in v_o
        ]
    assert out["Бюджет ФОТ"]["A8"].value == 1

    ws = out["Бюджет ФОТ"]
    allowed = {out["Параметры"][f"A{i}"].value for i in range(23, 30)}
    filled = [r for r in range(8, 68) if ws.cell(r, 4).value]
    assert filled and filled == list(range(8, 8 + len(filled)))
    for r in filled:
        assert ws.cell(r, 2).value in allowed  # SUMIF свода найдёт БЮ
        assert ws.cell(r, 3).value
        assert ws.cell(r, 8).value == 1
    assert sum(ws.cell(r, 7).value for r in filled) == 10
    assert ws.cell(filled[-1] + 1, 7).value is None
    assert out["Параметры"]["B8"].value == "ЖК «Тестовый» & Ко"
    assert out["Параметры"]["B9"].value.startswith("ЧС-")
    assert out["Параметры"]["B11"].value is not None or "P11" not in case_01()["object_params"]
    assert all(not ws._images for ws in out)  # картинок прежнего бренда в шаблоне нет


async def test_result_workbook(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id)).content)
    _, data = by_suffix(files, 1)
    wb = openpyxl.load_workbook(io.BytesIO(data))
    assert wb.sheetnames == ["По должностям", "По подразделениям", "По БЮ", "Параметры запроса"]
    assert wb["По должностям"].max_row == 218 + 2
    last = wb["По БЮ"].max_row
    assert wb["По БЮ"].cell(last, 1).value == "ИТОГО"
    assert wb["По БЮ"].cell(last, 5).value == 10


# ---------- общие свойства ----------


async def test_no_synthetic_fio_anywhere(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id)).content)
    for name, data in files.items():
        assert not any(FIO in xml for xml in xml_parts(data).values()), name
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            strings = [zf.read(n).decode("utf-8", "replace") for n in zf.namelist()]
        assert not any(FIO in s for s in strings), name


async def test_package_is_fast_and_deterministic(client: httpx.AsyncClient, version_id: int):
    started = time.perf_counter()
    first = await get_zip(client, version_id)
    assert time.perf_counter() - started <= 5
    second = await get_zip(client, version_id)
    a, b = open_zip(first.content), open_zip(second.content)
    assert list(a) == list(b)
    for name in a:
        assert a[name] == b[name], name
    assert first.content == second.content


async def test_read_access_for_every_role(client: httpx.AsyncClient, version_id: int):
    urls = [
        f"{API}/versions/{version_id}/documents/catalog",
        f"{API}/versions/{version_id}/documents.zip",
        f"{API}/versions/{version_id}/documents/order",
        f"{API}/versions/{version_id}/documents/order/preview",
    ]
    for role in ("admin", "calc_user", "viewer"):
        await client.post(f"{API}/auth/logout")
        await login(client, role)
        for url in urls:
            assert (await client.get(url)).status_code == 200, (role, url)
    await client.post(f"{API}/auth/logout")
    for url in urls:
        r = await client.get(url)
        assert r.status_code == 401
        assert r.headers["content-type"].startswith("application/problem+json")


# ---------- свой логотип контура и автор документов (спринт 47) ----------

ORG = "ООО Синт-Пример"
SERVICE_NAME = "Расчёт численности"


def logo_png(size: tuple[int, int] = (200, 100)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", size, (10, 120, 200, 255)).save(buf, format="PNG")
    return buf.getvalue()


async def set_logo(client: httpx.AsyncClient, data: bytes, mode: str = "custom") -> bytes:
    """Загрузка логотипа контура администратором; возвращает PNG, как он хранится на сервере."""
    r = await client.post(
        f"{API}/admin/settings/contours/developer/logo",
        files={"file": ("logo.png", data, "image/png")},
    )
    assert r.status_code == 200, r.text
    stored = (await client.get(f"{API}/branding/developer/logo.png")).content
    if mode != "custom":
        r = await client.put(
            f"{API}/admin/settings/contours/developer/logo-mode", json={"mode": mode}
        )
        assert r.status_code == 200, r.text
    return stored


async def set_org(client: httpx.AsyncClient, org_name: str) -> None:
    r = await client.put(
        f"{API}/admin/settings/contours/developer",
        json={"name": "Застройщик", "short_name": "Застройщик", "org_name": org_name},
    )
    assert r.status_code == 200, r.text


def creator(data: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        core = zf.read("docProps/core.xml").decode("utf-8")
    m = re.search(r"<dc:creator[^>]*>([^<]*)</dc:creator>", core)
    return m[1] if m else ""


def docx_pair(files: dict[str, bytes]) -> list[bytes]:
    return [by_suffix(files, 5)[1], by_suffix(files, 2)[1]]


async def test_docx_default_no_logo(client: httpx.AsyncClient, version_id: int):
    files = open_zip((await get_zip(client, version_id)).content)
    for data in docx_pair(files):
        assert not [n for n in open_zip(data) if n.startswith("word/media/")]
        assert creator(data) == SERVICE_NAME
    # скрытый логотип контура — тоже без картинок
    await set_logo(client, logo_png(), mode="hidden")
    files = open_zip((await get_zip(client, version_id)).content)
    for data in docx_pair(files):
        assert not [n for n in open_zip(data) if n.startswith("word/media/")]


async def test_docx_custom_logo(client: httpx.AsyncClient, version_id: int):
    stored = await set_logo(client, logo_png())
    await set_org(client, ORG)
    files = open_zip((await get_zip(client, version_id)).content)
    for data in docx_pair(files):
        parts = open_zip(data)
        headers = [n for n in parts if re.fullmatch(r"word/header\d*\.xml", n)]
        assert headers
        for n in headers:
            xml = parts[n].decode("utf-8")
            assert xml.count("<a:blip") == 1, n
            assert 'cy="480693"' in re.search(r"<wp:extent[^>]*>", xml)[0], n
        media = [n for n in parts if n.startswith("word/media/")]
        assert len(media) == 1 and media[0].endswith(".png")
        assert parts[media[0]] == stored
        assert creator(data) == ORG
        for name, xml in xml_parts(data).items():
            assert "{{" not in xml and "{%" not in xml, name  # теги тела отрендерены
    text = "\n".join(p.text for p in Document(io.BytesIO(by_suffix(files, 5)[1])).paragraphs)
    assert "ЖК «Тестовый» & Ко" in text


async def test_docx_wide_logo_limited_by_width(client: httpx.AsyncClient, version_id: int):
    await set_logo(client, logo_png((1000, 100)))
    files = open_zip((await get_zip(client, version_id)).content)
    xml = open_zip(by_suffix(files, 5)[1])["word/header1.xml"].decode("utf-8")
    cx, cy = (int(v) for v in re.search(r'<wp:extent cx="(\d+)" cy="(\d+)"', xml).groups())
    assert cx == 2876666 and cy < 480693


async def test_xlsx_custom_logo(client: httpx.AsyncClient, version_id: int):
    await set_logo(client, logo_png())
    await set_org(client, ORG)
    files = open_zip((await get_zip(client, version_id)).content)
    wb = openpyxl.load_workbook(io.BytesIO(by_suffix(files, 4)[1]))
    assert len(wb.worksheets) == 6
    for ws in wb:
        assert len(ws._images) == 1, ws.title
        img = ws._images[0]
        assert img.anchor._from.col == 0 and img.anchor._from.row == 0, ws.title  # A1
        ext = img.anchor.ext  # размер на листе в EMU (1 px = 9525)
        assert ext.height == 50 * 9525 and ext.width == 100 * 9525
    assert wb.properties.creator == ORG
    # в режиме hidden в книге бюджета (файл 4 пакета) нет картинок; автор — организация контура
    await set_logo(client, logo_png(), mode="hidden")
    files = open_zip((await get_zip(client, version_id)).content)
    wb = openpyxl.load_workbook(io.BytesIO(by_suffix(files, 4)[1]))
    assert all(not ws._images for ws in wb)
    assert wb.properties.creator == ORG
