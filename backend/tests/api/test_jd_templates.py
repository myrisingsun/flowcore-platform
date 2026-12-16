"""Типовая форма ДИ (спринт 29): версии формы, разделы, загрузка DOCX, контуры.

Данные синтетические; ФИО в форме и ответах нет."""

import asyncio
import io
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from docx import Document
from openpyxl import Workbook
from sqlalchemy import event, func, select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.db.models import ChangeLog, JdTemplate
from app.services import jd_form, jd_templates
from app.services.jd_render import MARK_DESCRIPTIONS, MARKS, SAMPLE_CONTEXT, render_docx
from tests.api.test_requests import login
from tests.unit.test_jd_form import (
    AUTHOR,
    authored_form,
    everywhere,
    field,
    fields_left,
    lzma_corrupt,
    members,
    nested_field,
    rebuild,
    simple,
    with_body,
    with_rel,
    word_like_form,
)

API = "/api/v1"
URL = f"{API}/legal/jd-template"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
DEFAULT = Path(__file__).resolve().parents[2] / "templates" / "jd_default.docx"
MC = {"X-Contour": "mc"}
DEV = {"X-Contour": "developer"}
# метки формы с описаниями — в порядке MARKS
MARKS_OUT = [{"name": name, "description": MARK_DESCRIPTIONS[name]} for name in MARKS]
SECTIONS = {
    "general": "Синт-общее 1\nСинт-общее 2",
    "rights": "Синт-право",
    "responsibility": "Синт-ответственность",
}


def make_docx(*paragraphs: str) -> bytes:
    doc = Document()
    for text in paragraphs:
        doc.add_paragraph(text)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def with_member(data: bytes, name: str, content: bytes = b"synthetic") -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            dst.writestr(info, src.read(info))
        dst.writestr(name, content)
    return out.getvalue()


async def upload(
    client: httpx.AsyncClient, data: bytes, name: str = "forma.docx", **kw: Any
) -> httpx.Response:
    return await client.post(URL, files={"file": (name, data, DOCX)}, **kw)


async def current(client: httpx.AsyncClient, **kw: Any) -> dict[str, Any]:
    r = await client.get(URL, **kw)
    assert r.status_code == 200, r.text
    body: dict[str, Any] = r.json()
    return body


async def test_current_creates_default_version(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    body = await current(client)
    assert body["version"] == 1
    assert body["file_name"].endswith(".docx")
    assert body["marks"] == MARKS_OUT
    assert set(body["sections"]) == {"general", "rights", "responsibility"}
    assert all(body["sections"][k].strip() for k in body["sections"])
    assert datetime.fromisoformat(body["created_at"])
    assert (await current(client))["version"] == 1  # повтор версий не плодит

    count = (await db.execute(select(func.count()).select_from(JdTemplate))).scalar_one()
    assert count == 1
    r = await client.get(f"{URL}.docx")
    assert r.status_code == 200
    assert r.headers["content-type"] == DOCX
    assert r.headers["content-disposition"].startswith("attachment;")
    assert_default_form(r.content)


def assert_default_form(stored: bytes) -> None:
    """Версия 1 — типовая форма после той же нормализации, что и загрузка: тело как в файле,
    без эскиза и customXml, свойства — только даты."""
    jd_form.assert_normalized(stored)
    parts, source = members(stored), members(DEFAULT.read_bytes())
    assert parts["word/document.xml"] == source["word/document.xml"]
    assert not any(n.startswith(("customXml/", "docProps/thumbnail")) for n in parts)


async def test_versions(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    await login(client, "admin")
    first = await client.get(f"{URL}.docx")

    # правка разделов — версия 2 с тем же DOCX
    r = await client.put(f"{URL}/sections", json=SECTIONS)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["version"] == 2
    assert body["sections"] == SECTIONS
    assert body["marks"] == MARKS_OUT
    assert (await client.get(f"{URL}.docx")).content == first.content

    # загрузка — версия 3 с текущими разделами
    form = make_docx("{{ position }} {{ legal_entity }}", "{{ rate }}")
    r = await upload(client, form, "Моя форма.docx")
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["version"] == 3
    assert body["file_name"] == "Моя форма.docx"
    assert body["sections"] == SECTIONS
    stored = (await client.get(f"{URL}.docx")).content
    assert members(stored)["word/document.xml"] == members(form)["word/document.xml"]
    assert (await current(client))["version"] == 3

    versions = (await client.get(f"{URL}/versions")).json()
    assert [v["version"] for v in versions] == [3, 2, 1]  # от новой к старой
    assert [v["file_name"] for v in versions][0] == "Моя форма.docx"
    assert set(versions[0]) == {"version", "file_name", "created_at", "created_by"}
    assert versions[0]["created_by"] == "admin"
    assert versions[2]["created_by"] is None  # версия 1 создана системой

    # правка разделов после загрузки сохраняет загруженный DOCX
    assert (await client.put(f"{URL}/sections", json=SECTIONS)).json()["version"] == 4
    assert (await client.get(f"{URL}.docx")).content == stored


async def test_contours_are_separate(
    client: httpx.AsyncClient, contour_users: dict[str, dict[str, str]], db: AsyncSession
) -> None:
    await login(client, "both_admin")
    assert (await current(client, headers=DEV))["version"] == 1
    assert (await client.put(f"{URL}/sections", json=SECTIONS, headers=DEV)).json()["version"] == 2
    form = make_docx("{{ position }}")
    assert (await upload(client, form, headers=DEV)).json()["version"] == 3

    mc = await current(client, headers=MC)
    assert mc["version"] == 1
    assert mc["sections"] != SECTIONS
    assert_default_form((await client.get(f"{URL}.docx", headers=MC)).content)
    assert [v["version"] for v in (await client.get(f"{URL}/versions", headers=MC)).json()] == [1]
    assert (await client.put(f"{URL}/sections", json=SECTIONS, headers=MC)).json()["version"] == 2
    assert (await current(client, headers=DEV))["version"] == 3

    rows = (await db.execute(select(JdTemplate.contour, JdTemplate.version))).all()
    assert sorted(rows) == [
        ("developer", 1),
        ("developer", 2),
        ("developer", 3),
        ("mc", 1),
        ("mc", 2),
    ]


async def test_upload_macro_docx(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    good = make_docx("{{ position }}")

    macro = with_member(good, "word/vbaProject.bin")
    r = await upload(client, macro)
    assert r.status_code == 422, r.text

    r = await upload(client, good, "forma.doc")
    assert r.status_code == 422, r.text
    r = await upload(client, good, "forma.docm")
    assert r.status_code == 422, r.text
    r = await upload(client, good, "forma")
    assert r.status_code == 422, r.text
    r = await upload(client, b"not a zip at all", "forma.docx")
    assert r.status_code == 422, r.text
    r = await upload(client, b"", "forma.docx")
    assert r.status_code == 422, r.text
    wb = Workbook()  # xlsx под видом docx: тип по содержимому не совпадает с расширением
    buf = io.BytesIO()
    wb.save(buf)
    r = await upload(client, buf.getvalue(), "forma.docx")
    assert r.status_code == 422, r.text

    big = b"0" * (5 * 1024 * 1024 + 1)
    r = await upload(client, big)
    assert r.status_code == 413, r.text
    assert "5 МБ" in r.json()["detail"]

    # ни одна из отклонённых загрузок не создала версию
    assert (await current(client))["version"] == 1


async def test_upload_bad_form_is_422_and_creates_no_version(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    assert (await current(client))["version"] == 1

    r = await upload(client, make_docx("{{ position }}", "{{ fio }}"))
    assert r.status_code == 422
    assert r.json()["detail"] == "Форма содержит неизвестные метки: fio"

    r = await upload(client, make_docx("{{ ''.__class__.__mro__ }}"))
    assert r.status_code == 422
    assert r.json()["detail"] == "Ошибка в форме: недопустимая конструкция"

    r = await upload(client, make_docx("Абзац", "{% for x in functions %}"))
    assert r.status_code == 422
    assert r.json()["detail"] == "Ошибка в форме: строка 2"

    assert (await current(client))["version"] == 1
    count = (await db.execute(select(func.count()).select_from(JdTemplate))).scalar_one()
    assert count == 1


async def test_upload_rejects_active_content(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Внедрённые документы и объекты, посторонние части, внешние связи не на http / https /
    mailto, метки шаблона в коде поля — 422 с причиной словами, без значений из файла; версия
    не создаётся. Типовая форма и форма из Word проходят."""
    await login(client, "admin")
    bad = "Форма содержит недопустимые элементы: "
    rels = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    alt_rel = f'<Relationship Id="rId901" Type="{rels}/aFChunk" Target="synt.html"/>'
    file_link = (
        f'<Relationship Id="rId902" Type="{rels}/hyperlink" Target="file:///etc/synt" '
        'TargetMode="External"/>'
    )
    quoted_link = (  # кавычка дописала бы в поле HYPERLINK LibreOffice свой адрес (R45)
        f'<Relationship Id="rId903" Type="{rels}/hyperlink" '
        'Target="https://example.invalid/&quot; &quot;smb://synt-server/share/x" '
        'TargetMode="External"/>'
    )
    no_target = f'<Relationship Id="rId904" Type="{rels}/styles"/>'  # был 500 (N1)
    form = make_docx("{{ position }}")
    cases = (
        (with_rel(file_link, form), "гиперссылка не на http, https или mailto"),
        (with_rel(quoted_link, form), "гиперссылка не на http, https или mailto"),
        (with_rel(no_target, form), "связь за пределы документа"),
        (with_rel(alt_rel, form), "внедрённый документ (altChunk)"),
        (
            rebuild(with_rel(alt_rel, form), {"word/synt.html": b"<html>synt</html>"}),
            "посторонние части архива",
        ),
        (rebuild(form, {"foo/bar.bin": b"synt"}), "посторонние части архива"),
        (  # поле собирается подстановкой: «INCLUDE» из метки + «TEXT» в коде поля
            with_body(field('{{ "INCLUDE" }}TEXT "file:///proc/1/environ"')),
            "метки шаблона в коде поля или адресе связи",
        ),
        (
            rebuild(form, {"word/embeddings/synt.docx": b"synt"}),
            "внедрённые объекты (OLE, пакеты, ActiveX)",
        ),
    )
    for data, reason in cases:
        r = await upload(client, data)
        assert r.status_code == 422, reason
        assert r.json()["detail"] == bad + reason
        assert "environ" not in r.text and "synt" not in r.text
    assert (await current(client))["version"] == 1

    r = await upload(client, DEFAULT.read_bytes(), "Типовая форма ДИ.docx")
    assert r.status_code == 201, r.text
    assert r.json()["version"] == 2
    r = await upload(client, word_like_form(), "Форма из Word.docx")
    assert r.status_code == 201, r.text
    assert r.json()["version"] == 3
    stored = (await client.get(f"{URL}.docx")).content
    footer = next(n for n in members(stored) if n.startswith("word/footer"))
    assert fields_left(stored, footer) == ["PAGE", "NUMPAGES"]  # номера страниц — поля
    assert b'<w:fldSimple w:instr="PAGE">' in members(stored)[footer]


async def test_upload_normalizes_fields(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Поля, которые прежде отклонялись (INCLUDETEXT, INCLUDEPICTURE, HYPERLINK на file:,
    MERGEFIELD, вложенные), форма принимает: в сохранённой форме — только текст их результата,
    кода и разметки поля нет."""
    await login(client, "admin")
    forms = (
        with_body(field(' INCLUDETEXT "file:///proc/1/environ" ')),
        with_body(simple(" INCLUDEPICTURE &quot;file:///proc/self/environ&quot; ")),
        with_body(simple("HYPERLINK &quot;file:///etc/synt&quot;")),
        with_body(field(" MERGEFIELD synt ")),
        with_body(nested_field("INCLUDETEXT")),
    )
    for n, data in enumerate(forms, start=2):
        r = await upload(client, data)
        assert r.status_code == 201, r.text
        assert r.json()["version"] == n
        stored = (await client.get(f"{URL}.docx")).content
        assert fields_left(stored) == []
        assert everywhere(stored, "environ") == [] and everywhere(stored, "synt") == []


async def test_upload_corrupt_member_is_422(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Повреждённый сжатый поток части (LZMA) — 422 «Файл повреждён…», а не 500: и в .rels
    (читает общая проверка файла), и в обычной части (читает нормализация)."""
    await login(client, "admin")
    for member in ("word/styles.xml", "_rels/.rels"):
        r = await upload(client, lzma_corrupt(make_docx("{{ position }}"), member))
        assert r.status_code == 422, member
        assert r.json()["detail"] == jd_form.DAMAGED
    assert (await current(client))["version"] == 1


async def test_upload_size_limits_before_xml(
    client: httpx.AsyncClient,
    users: dict[str, str],
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Распакованная форма больше 20 МБ или XML-часть больше 2 МБ — 422 по оглавлению архива,
    до проверки содержимого (check_file разбирает XML) и пробной подстановки."""
    await login(client, "admin")
    mb = 1024 * 1024
    form = make_docx("{{ position }}")
    huge = rebuild(form, {"word/media/image1.png": b"\0" * (20 * mb)})
    padded = with_body("<w:p/>" * (2 * mb // 6 + 1))

    def forbidden(*args: object, **kw: object) -> str:
        raise AssertionError("содержимое архива до проверки лимитов не разбирается")

    monkeypatch.setattr(jd_templates, "check_file", forbidden)
    for data, detail in ((huge, jd_form.UNPACKED_TOO_BIG), (padded, jd_form.XML_PART_TOO_BIG)):
        assert len(data) < 5 * mb
        r = await upload(client, data)
        assert r.status_code == 422
        assert r.json()["detail"] == detail
    assert "20 МБ" in jd_form.UNPACKED_TOO_BIG and "2 МБ" in jd_form.XML_PART_TOO_BIG
    assert (await current(client))["version"] == 1


async def test_upload_strips_document_properties(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Автор, кем изменён, примечания, название, тема, ключевые слова, руководитель,
    организация и эскиз загруженной формы не сохраняются и не попадают в ДИ."""
    await login(client, "admin")
    data = authored_form()
    assert any(AUTHOR.encode() in body for body in members(data).values())
    r = await upload(client, data)
    assert r.status_code == 201, r.text

    stored = (await client.get(f"{URL}.docx")).content
    row = (await db.execute(select(JdTemplate.docx).where(JdTemplate.version == 2))).scalar_one()
    assert row == stored
    parts = members(stored)
    assert not any(AUTHOR.encode() in body for body in parts.values())
    assert not any(n.startswith("docProps/thumbnail") for n in parts)
    assert parts["word/document.xml"] == members(data)["word/document.xml"]
    generated = members(render_docx(stored, dict(SAMPLE_CONTEXT)))
    assert not any(AUTHOR.encode() in body for body in generated.values())
    assert "Синт-Инженер".encode() in generated["word/document.xml"]


async def test_legal_responses_are_no_store(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    """Ответы /api/v1/legal* (форма, выгрузки, ошибки) не кэшируются: разделы и названия
    вводятся вручную и могут содержать ФИО."""
    await login(client, "admin")
    for path in (URL, f"{URL}.docx", f"{URL}/versions", f"{API}/legal/imports/template.xlsx"):
        r = await client.get(path)
        assert r.status_code == 200, path
        assert r.headers["cache-control"] == "no-store", path
    r = await upload(client, b"not a zip at all")
    assert r.status_code == 422
    assert r.headers["cache-control"] == "no-store"


async def test_sections_validation(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    limit = {"general": "а" * 20000, "rights": "", "responsibility": "б" * 20000}
    r = await client.put(f"{URL}/sections", json=limit)
    assert r.status_code == 200, r.text
    assert r.json()["sections"] == limit

    for bad in (
        {**SECTIONS, "general": "а" * 20001},
        {"general": "x", "rights": "y"},  # нет раздела
        {**SECTIONS, "other": "z"},  # лишний раздел
        {**SECTIONS, "rights": None},
    ):
        r = await client.put(f"{URL}/sections", json=bad)
        assert r.status_code == 422, bad.keys()
    assert (await current(client))["version"] == 2


async def test_change_log(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    secret = "Синт-секретный текст раздела"
    assert (
        await client.put(f"{URL}/sections", json={**SECTIONS, "general": secret})
    ).status_code == 200
    assert (await upload(client, make_docx("{{ position }}"), "Синт-файл.docx")).status_code == 201

    db.expire_all()
    rows = (
        (
            await db.execute(
                select(ChangeLog).where(ChangeLog.entity == "jd_template").order_by(ChangeLog.id)
            )
        )
        .scalars()
        .all()
    )
    assert [(r.field, r.old_value, r.new_value) for r in rows] == [
        ("sections", "1", "2"),
        ("file", "2", "3"),
    ]
    assert all(r.contour == "developer" and r.user_id is not None for r in rows)
    assert all(r.entity_key == "form" for r in rows)
    dumped = " ".join(
        str(v) for r in rows for v in (r.entity_key, r.old_value, r.new_value, r.comment)
    )
    assert "секретный" not in dumped
    assert "Синт-файл" not in dumped


async def test_concurrent_versions_are_serialized(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    # первое обращение к «пустому» контуру тоже безопасно
    first = await asyncio.gather(*(client.get(URL) for _ in range(3)))
    assert [r.status_code for r in first] == [200, 200, 200]
    assert {r.json()["version"] for r in first} == {1}

    results = await asyncio.gather(
        *(client.put(f"{URL}/sections", json={**SECTIONS, "rights": f"п{i}"}) for i in range(4))
    )
    assert [r.status_code for r in results] == [200] * 4
    assert sorted(r.json()["version"] for r in results) == [2, 3, 4, 5]


async def test_metadata_reads_do_not_load_docx(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession, engine: AsyncEngine
) -> None:
    await login(client, "admin")
    assert (await upload(client, make_docx("{{ position }}"))).status_code == 201

    statements: list[str] = []

    def spy(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        statements.append(statement)

    event.listen(engine.sync_engine, "before_cursor_execute", spy)
    try:
        assert (await client.get(URL)).status_code == 200
        assert (await client.get(f"{URL}/versions")).status_code == 200
        metadata = [s for s in statements if "jd_templates" in s]
        assert metadata
        assert not any("jd_templates.docx" in s for s in metadata), metadata

        statements.clear()
        assert (await client.get(f"{URL}.docx")).status_code == 200  # а скачивание читает файл
        assert any("jd_templates.docx" in s for s in statements)

        # загрузка новой формы старый файл не читает, правка разделов — читает (копия)
        statements.clear()
        assert (await upload(client, make_docx("{{ rate }}"))).status_code == 201
        assert not any(
            "jd_templates.docx" in s for s in statements if s.lstrip().upper().startswith("SELECT")
        )
        statements.clear()
        assert (await client.put(f"{URL}/sections", json=SECTIONS)).status_code == 200
        assert any(
            "jd_templates.docx" in s for s in statements if s.lstrip().upper().startswith("SELECT")
        )
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", spy)


async def test_versions_list_does_not_load_docx(
    client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession
) -> None:
    await login(client, "admin")
    form = make_docx("{{ position }}")
    assert (await upload(client, form)).status_code == 201
    versions = (await client.get(f"{URL}/versions")).json()
    assert len(versions) == 2
    assert "docx" not in versions[0]
    assert "sections" not in versions[0]


async def test_roles(client: httpx.AsyncClient, users: dict[str, str], db: AsyncSession) -> None:
    assert (await client.get(URL)).status_code == 401
    for role in ("viewer",):  # calc_user правит (ADR-22)
        await login(client, role)
        # гость читает (ADR-22): первая выдача — типовая форма, версия 1 без автора
        assert (await client.get(URL)).status_code == 200
        assert (await client.get(f"{URL}.docx")).status_code == 200
        assert (await client.get(f"{URL}/versions")).status_code == 200
        assert (await client.put(f"{URL}/sections", json=SECTIONS)).status_code == 403
        assert (await upload(client, make_docx("{{ position }}"))).status_code == 403
    rows = (await db.execute(select(JdTemplate.version, JdTemplate.created_by))).all()
    assert [tuple(r) for r in rows] == [(1, None)]
