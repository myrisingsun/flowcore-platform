import io
import re
import zipfile
from datetime import date, datetime
from decimal import Decimal
from types import SimpleNamespace

import openpyxl
import pytest
from docx import Document

from app.core.errors import AppError
from app.services import documents as d
from app.services.export import write_text

TEMPLATE_FILES = ("order_pr5.docx", "request_pr2.docx", "budget_pr4.xlsx")
_W = "[А-ЯЁ][а-яё]+"
_FIO = re.compile(
    rf"{_W}\s+[А-ЯЁ]\.\s?[А-ЯЁ]\.|[А-ЯЁ]\.\s?[А-ЯЁ]\.\s+{_W}|{_W}\s+{_W}\s+{_W}(?:вич|вна|ич|ична)\b"
)


def test_int_words_and_noun():
    assert d.int_words(0) == "ноль"
    assert d.int_words(10) == "десять"
    assert d.int_words(1) == "одна"
    assert d.int_words(378) == "триста семьдесят восемь"
    assert d.int_words(21_002) == "двадцать одна тысяча две"
    assert d.int_words(-2) == "минус две"
    assert [d.units_noun(n) for n in (1, 2, 5, 11, 21)] == [
        "штатная единица",
        "штатные единицы",
        "штатных единиц",
        "штатных единиц",
        "штатная единица",
    ]


def test_formatting():
    nb = " "
    assert d.fmt_value(12345) == f"12{nb}345"
    assert d.fmt_value(1200.0) == f"1{nb}200"
    assert d.fmt_value(2.5) == "2,5"
    assert d.fmt_value("2027-01-01") == "01.01.2027"
    assert d.fmt_value("премиум") == "премиум"
    assert d.fmt_value(None) == ""
    assert d.fmt_date_long(date(2026, 9, 5)) == "«05» сентября 2026 г."


def test_object_type_line_and_milestones():
    assert d.object_type_line("очередь").startswith("☐ Проект   ☒ Очередь")
    assert "(тип в запросе: жилой)" in d.object_type_line("жилой")
    rows = d.milestone_rows(
        {"10": {"name": "B", "start": "2027-02"}, "2": {"name": "A"}, "x": "2027-05-01"}
    )
    assert [r["name"] for r in rows] == ["A", "B", "x"]
    assert rows[1]["period"] == "02.2027" and rows[2]["period"] == "05.2027"


def test_filename_sanitized():
    req = SimpleNamespace(number="ЧС-2026-001", object_name='ЖК "Юг"/2: <очередь> | *?\n')
    name = d.filename(d.SPECS["order"], req)  # type: ignore[arg-type]
    prefix = "ЧС-2026-001_Прил. 5_ЖК"
    assert name.startswith(prefix + " ") and name.endswith(".docx")
    assert not re.search(r'[\\/:*?"<>|\n]', name)


def test_parse_keys():
    assert d.parse_keys(None) == ["order", "request", "result", "budget"]
    assert d.parse_keys("budget, order,order") == ["order", "budget"]
    for bad in ("nope", "order,nope", ""):
        with pytest.raises(AppError) as e:
            d.parse_keys(bad)
        assert e.value.status == 422


def test_object_share_is_full():
    assert d.object_share("Продукт", None) == Decimal(1)


def test_stable_zip_is_byte_deterministic():
    src = io.BytesIO()
    with zipfile.ZipFile(src, "w") as zf:
        zf.writestr("a.xml", "<a/>")
        zf.writestr(
            "docProps/core.xml",
            '<dcterms:modified xsi:type="dcterms:W3CDTF">2001-01-01T00:00:00Z</dcterms:modified>',
        )
    stamp = datetime(2026, 9, 29, 12, 0)
    once = d.stable_zip(src.getvalue(), stamp)
    assert once == d.stable_zip(src.getvalue(), stamp)
    with zipfile.ZipFile(io.BytesIO(once)) as zf:
        assert {i.date_time for i in zf.infolist()} == {d.ZIP_EPOCH}
        assert b"2026-09-29T12:00:00Z" in zf.read("docProps/core.xml")


def test_write_text_blocks_formula_injection():
    ws = openpyxl.Workbook().active
    for i, value in enumerate(("=1+1", "+cmd", "-2+3", "@SUM(A1)", "\tx", "обычный"), 1):
        write_text(ws.cell(i, 1), value)
    assert [ws.cell(i, 1).data_type for i in range(1, 7)] == ["s"] * 6
    assert ws.cell(1, 1).quotePrefix is True and ws.cell(6, 1).quotePrefix is False


def test_templates_have_no_personal_data():
    for name in TEMPLATE_FILES:
        path = d.TEMPLATES_DIR / name
        with zipfile.ZipFile(path) as zf:
            for part in zf.namelist():
                if part.endswith((".xml", ".vml")):
                    text = re.sub(r"<[^>]+>", " ", zf.read(part).decode("utf-8", "replace"))
                    assert not _FIO.search(text), (name, part)
    for name in TEMPLATE_FILES[:2]:
        props = Document(d.TEMPLATES_DIR / name).core_properties
        assert props.author == "" and props.last_modified_by == ""
    wb = openpyxl.load_workbook(d.TEMPLATES_DIR / "budget_pr4.xlsx")
    assert not wb.properties.creator and wb.properties.lastModifiedBy is None


def test_request_template_params_match_seed():
    doc = Document(d.TEMPLATES_DIR / "request_pr2.docx")
    table = next(t for t in doc.tables if t.rows[0].cells[0].text == "Код")
    tags = {r.cells[0].text: r.cells[3].text for r in table.rows if r.cells[0].text[:1] == "P"}
    assert tags == {f"P{i:02d}": f"{{{{ pv.P{i:02d} }}}}" for i in range(1, 27)}
    from app.services.params import params_schema

    seed = {p["code"]: (p["name"], p["unit"]) for p in params_schema()["object_params"]}
    for r in table.rows:
        code = r.cells[0].text
        if code in seed:
            assert (r.cells[1].text.strip(), r.cells[2].text.strip()) == (
                seed[code][0].strip(),
                seed[code][1].strip(),
            )
