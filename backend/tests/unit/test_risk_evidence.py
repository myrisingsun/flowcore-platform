"""Проверка файлов-доказательств (спринт 20): офисные архивы без макросов, ActiveX,
внедрённых объектов и внешних связей, лимит элементов; имена файлов и ссылки. Архивы
генерируются в тесте, данные вымышленные."""

import io
import zipfile

import pytest

from app.core.errors import AppError
from app.services.risk_evidence import (
    ACTIVE_CONTENT,
    DAMAGED,
    MAX_ZIP_MEMBERS,
    _check_url,
    _safe_name,
    ascii_name,
    check_file,
)
from tests.unit.test_jd_form import lzma_corrupt

CT = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'
RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def rels(*items: tuple[str, str, str | None]) -> str:
    body = "".join(
        f'<Relationship Id="r{i}" Type="{REL}/{kind}" Target="{target}"'
        + (f' TargetMode="{mode}"' if mode else "")
        + "/>"
        for i, (kind, target, mode) in enumerate(items)
    )
    return f'<?xml version="1.0"?><Relationships xmlns="{RELS_NS}">{body}</Relationships>'


def docx(extra: dict[str, str | bytes] | None = None, content_types: str = CT) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("[Content_Types].xml", content_types)
        z.writestr("word/document.xml", "<document/>")
        for name, data in (extra or {}).items():
            z.writestr(name, data)
    return buf.getvalue()


def xlsx(extra: dict[str, str | bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("[Content_Types].xml", CT)
        z.writestr("xl/workbook.xml", "<workbook/>")
        for name, data in extra.items():
            z.writestr(name, data)
    return buf.getvalue()


def rejected(name: str, data: bytes) -> str:
    with pytest.raises(AppError) as exc:
        check_file(name, data)
    assert exc.value.status == 422
    return str(exc.value.detail)


def test_plain_office_files_accepted() -> None:
    assert check_file("a.docx", docx()).endswith("wordprocessingml.document")
    hyperlink = rels(("hyperlink", "https://docs.example/a", "External"))
    assert check_file("a.docx", docx({"word/_rels/document.xml.rels": hyperlink}))
    internal = rels(("styles", "styles.xml", None))
    assert check_file("a.docx", docx({"word/_rels/document.xml.rels": internal}))


@pytest.mark.parametrize(
    ("name", "data"),
    [
        ("macro.xlsx", xlsx({"xl/macrosheets/sheet1.xml": "<xm/>"})),
        ("macro.docx", docx({"word/vbaProject.bin": b"\x00"})),
        ("activex.docx", docx({"word/activeX/activeX1.xml": "<ax/>"})),
        ("ole.docx", docx({"word/embeddings/oleObject1.bin": b"\x00"})),
        (
            "enabled.docx",
            docx(
                content_types=CT.replace(
                    "/>",
                    '><Override ContentType="application/'
                    'vnd.ms-word.document.macroEnabled.main+xml"/></Types>',
                )
            ),
        ),  # fmt: skip
        (
            "template.docx",
            docx(
                {
                    "word/_rels/settings.xml.rels": rels(
                        ("attachedTemplate", "http://evil.example/t.dotm", "External")
                    )
                }
            ),
        ),  # fmt: skip
        (
            "ole-link.docx",
            docx(
                {
                    "word/_rels/document.xml.rels": rels(
                        ("oleObject", "file:///c:/x.xls", "External")
                    )
                }
            ),
        ),  # fmt: skip
        (
            "image-link.docx",
            docx(
                {
                    "word/_rels/document.xml.rels": rels(
                        ("image", "http://tracker.example/p.png", "External")
                    )
                }
            ),
        ),  # fmt: skip
    ],
    ids=lambda v: v if isinstance(v, str) else "zip",
)
def test_active_content_rejected(name: str, data: bytes) -> None:
    assert rejected(name, data) == ACTIVE_CONTENT


def test_too_many_members_and_broken_rels() -> None:
    many = docx({f"word/media/p{i}.xml": "" for i in range(MAX_ZIP_MEMBERS)})
    assert rejected("many.docx", many) == DAMAGED
    broken = docx({"word/_rels/document.xml.rels": "<Relationships"})
    assert rejected("broken.docx", broken) == DAMAGED
    many_rels = rels(*[("styles", f"styles{i}.xml", None) for i in range(20)])
    rels_part = {"word/_rels/document.xml.rels": many_rels}
    corrupt = lzma_corrupt(docx(rels_part), "word/_rels/document.xml.rels")
    assert rejected("corrupt.docx", corrupt) == DAMAGED  # повреждённый поток LZMA — не 500


def test_safe_and_ascii_names() -> None:
    assert _safe_name("..\\dir/a\x07\x00b\u202ec.pdf") == "abc.pdf"
    assert _safe_name("\x01\x02") == "file"
    assert ascii_name('Акт "1"\\ \x7fитог.pdf') == "1 .pdf"
    assert ascii_name("Акт.pdf") == ".pdf"
    assert ascii_name("Акт") == "file"


def test_check_url() -> None:
    assert _check_url(" HTTPS://Docs.Example/a?b=1#c ") == "https://Docs.Example/a?b=1#c"
    for bad in ("javascript:alert(1)", "file:///etc/passwd", "data:text/html,x",
                "https://u:p@docs.example/", "https://u@docs.example/", "http:///a",
                "https://docs.example/a\tb", "https://docs.example:70000/",
                "https://docs.example/Тестов_Т.Т./", "https://docs.example/%D0%A2%D0%B5%D1%81"
                "%D1%82%D0%BE%D0%B2%20%D0%A2.%D0%A2."):  # fmt: skip
        with pytest.raises(AppError) as exc:
            _check_url(bad)
        assert exc.value.status == 422, bad
