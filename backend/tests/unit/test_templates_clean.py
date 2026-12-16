"""Шаблоны документов не несут следов прежнего бренда (спринт 47): ни в одной XML-части,
ни в картинках колонтитулов, ни в тексте шапки приложения."""

import re
import zipfile

import pytest

from app.services.documents import TEMPLATES_DIR
from tests.support.public_scan import deny_or_skip

TEMPLATES = sorted(p for p in TEMPLATES_DIR.iterdir() if p.suffix in (".docx", ".xlsx"))
PREVIOUS_REGULATION = re.compile(r"РБП|С\.3\.2|регламент\w*\s+бизнес-процесса", re.IGNORECASE)


def test_templates_found() -> None:
    assert {p.name for p in TEMPLATES} == {
        "request_pr2.docx",
        "order_pr5.docx",
        "budget_pr4.xlsx",
        "jd_default.docx",
        "risk_passport.docx",
        "risk_protocol.docx",
    }


@pytest.mark.parametrize("path", TEMPLATES, ids=lambda p: p.name)
def test_no_brand_in_templates(path) -> None:
    brand = deny_or_skip()
    with zipfile.ZipFile(path) as zf:
        for name in zf.namelist():
            if name.endswith((".xml", ".rels", ".vml")):
                text = zf.read(name).decode("utf-8", "replace")
                assert not brand.search(text), (path.name, name)


@pytest.mark.parametrize("path", TEMPLATES, ids=lambda p: p.name)
def test_templates_media_and_header(path) -> None:
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        if path.name in ("request_pr2.docx", "order_pr5.docx"):
            assert not [n for n in names if n.startswith("word/media/")], path.name
            text = "".join(
                zf.read(n).decode("utf-8", "replace") for n in names if n.endswith(".xml")
            )
            plain = re.sub(r"<[^>]+>", "", text)
            assert "РЕГЛАМЕНТУ" not in plain, path.name
            assert "Для служебного использования" in plain, path.name
        if path.name == "budget_pr4.xlsx":
            assert not [n for n in names if n.startswith("xl/media/")]


@pytest.mark.parametrize("path", TEMPLATES, ids=lambda p: p.name)
def test_no_previous_regulation(path) -> None:
    """В тексте XML-частей (без разметки) нет ссылок на регламент прежнего заказчика: «РБП»,
    «С.3.2», «Регламент(ом) бизнес-процесса» (спринт 49 и правка 13.12.2026)."""
    with zipfile.ZipFile(path) as zf:
        for name in zf.namelist():
            if name.endswith((".xml", ".rels", ".vml")):
                text = zf.read(name).decode("utf-8", "replace")
                plain = re.sub(r"<[^>]+>", "", text)
                assert not PREVIOUS_REGULATION.search(plain), (path.name, name)
