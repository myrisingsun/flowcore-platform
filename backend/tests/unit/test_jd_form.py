"""Загружаемая форма ДИ (спринт 29, R42): лимиты архива, нормализация, постусловие.

Формы синтетические, собраны в тесте; ФИО нет (маркер автора — «Синт-Автор»)."""

import io
import time
import tracemalloc
import zipfile
import zlib
from collections.abc import Iterator
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any

import pytest
from defusedxml import ElementTree
from docx import Document
from docx.oxml import parse_xml
from docx.oxml.ns import nsdecls
from lxml import etree
from PIL import Image

from app.core.errors import AppError
from app.services import jd_form
from app.services.jd_render import SAMPLE_CONTEXT, check_template, render_docx

DEFAULT = Path(__file__).resolve().parents[2] / "templates" / "jd_default.docx"
MB = 1024 * 1024
AUTHOR = "Синт-Автор"
BAD = "Форма содержит недопустимые элементы: "
EMBEDDED = "внедрённые объекты (OLE, пакеты, ActiveX)"
JINJA = "метки шаблона в коде поля или адресе связи"
MAIN = "основной документ не word/document.xml"
BAD_LINK = "гиперссылка не на http, https или mailto"
EXTERNAL = "внешняя связь"
EXTERNAL_REF = "внешняя ссылка в разметке"
REL_TYPE = "связь недопустимого типа"
OUTSIDE = "связь за пределы документа"
PART = "посторонние части архива"
DATA_BINDING = "привязка данных (dataBinding)"
FONT_EMBED = jd_form.FONT_EMBED
SVG_NOT_SUPPORTED = jd_form.SVG_NOT_SUPPORTED
REVISIONS_COMMENTS = jd_form.REVISIONS_COMMENTS
RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
REL_NS = RELS


def make_docx(*paragraphs: str) -> bytes:
    doc = Document()
    for text in paragraphs:
        doc.add_paragraph(text)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def members(data: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {name: z.read(name) for name in z.namelist()}


def rebuild(data: bytes, replace: dict[str, bytes], drop: tuple[str, ...] = ()) -> bytes:
    """Тот же DOCX с заменёнными / добавленными частями (replace) и без частей drop."""
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w") as dst:
        for info in src.infolist():
            if info.filename in drop or info.filename in replace:
                continue
            dst.writestr(info, src.read(info))
        for name, body in replace.items():
            dst.writestr(name, body, zipfile.ZIP_DEFLATED)
    return out.getvalue()


def with_body(xml: str, data: bytes | None = None) -> bytes:
    """Фрагмент WordprocessingML в начале тела document.xml."""
    data = data or make_docx("{{ position }}")
    doc = members(data)["word/document.xml"]
    head, sep, tail = doc.partition(b"<w:body>")
    assert sep
    return rebuild(data, {"word/document.xml": head + sep + xml.encode() + tail})


def with_rel(rel: str, data: bytes | None = None) -> bytes:
    """Ещё одна связь в word/_rels/document.xml.rels."""
    data = data or make_docx("{{ position }}")
    rels = members(data)["word/_rels/document.xml.rels"]
    body = rels.replace(b"</Relationships>", rel.encode() + b"</Relationships>")
    return rebuild(data, {"word/_rels/document.xml.rels": body})


def field(*instr: str) -> str:
    """Сложное поле Word: код разбит по нескольким w:instrText (как сохраняет Word)."""
    runs = "".join(f'<w:r><w:instrText xml:space="preserve">{i}</w:instrText></w:r>' for i in instr)
    return (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        + runs
        + '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>x</w:t></w:r>'
        + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )


def simple(instr: str) -> str:
    return f'<w:p><w:fldSimple w:instr="{instr}"><w:r><w:t>x</w:t></w:r></w:fldSimple></w:p>'


def _runs(paragraph: Any, *xml: str) -> None:
    for run in xml:
        paragraph._p.append(parse_xml(f"<w:r {nsdecls('w')}>{run}</w:r>"))


def add_field(paragraph: Any, code: str, result: str = "1") -> None:
    """Сложное поле Word в абзаце python-docx."""
    _runs(
        paragraph,
        '<w:fldChar w:fldCharType="begin"/>',
        f'<w:instrText xml:space="preserve">{code}</w:instrText>',
        '<w:fldChar w:fldCharType="separate"/>',
        f"<w:t>{result}</w:t>",
        '<w:fldChar w:fldCharType="end"/>',
    )


def word_like_form() -> bytes:
    """Синтетическая форма «как из Word»: заголовки и стили, колонтитулы с PAGE / NUMPAGES,
    нумерованный список, изображение, оглавление (в результате — HYPERLINK \\l и PAGEREF)."""
    doc = Document()
    section = doc.sections[0]
    header = section.header.paragraphs[0]
    header.text = "{{ legal_entity }} · Страница "
    add_field(header, " PAGE   \\* MERGEFORMAT ")
    footer = section.footer.paragraphs[0]
    footer.text = "Стр. "
    add_field(footer, " PAGE ")
    footer.add_run(" из ")
    add_field(footer, " NUMPAGES ")
    toc = doc.add_paragraph()
    _runs(
        toc,
        '<w:fldChar w:fldCharType="begin"/>',
        '<w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText>',
        '<w:fldChar w:fldCharType="separate"/>',
    )
    add_field(toc, ' HYPERLINK \\l "_Toc1" ', "Общие положения")
    add_field(toc, " PAGEREF _Toc1 \\h ", "1")
    _runs(toc, '<w:fldChar w:fldCharType="end"/>')
    doc.add_heading("ДОЛЖНОСТНАЯ ИНСТРУКЦИЯ {{ position }}", level=1)
    doc.add_paragraph("{{ legal_entity }}", style="Subtitle")
    doc.add_paragraph("Синт-пункт", style="List Number")
    doc.add_paragraph("{%p for x in functions %}")
    doc.add_paragraph("{{ x }}", style="List Bullet")
    doc.add_paragraph("{%p endfor %}")
    image = io.BytesIO()
    Image.new("RGB", (4, 4), (0, 120, 200)).save(image, "PNG")
    image.seek(0)
    doc.add_picture(image)
    date = doc.add_paragraph("Дата: ")
    add_field(date, ' DATE \\@ "dd.MM.yyyy" ')
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def accept(data: bytes) -> bytes:
    """Загрузка формы: нормализация, затем постусловие; возвращает сохраняемые байты."""
    out = jd_form.normalize(data, NOW)
    jd_form.assert_normalized(out)
    return out


def reject(data: bytes) -> str:
    with pytest.raises(AppError) as exc:
        accept(data)
    assert exc.value.status == 422
    return exc.value.detail


def assert_rejected(data: bytes) -> str:
    """Постусловие на готовых байтах (в обход нормализации): 422 с причиной."""
    with pytest.raises(AppError) as exc:
        jd_form.assert_normalized(data)
    assert exc.value.status == 422
    return exc.value.detail


# --- лимиты архива: по оглавлению zip, до разбора XML ---


def test_default_form_passes_all_checks() -> None:
    data = DEFAULT.read_bytes()
    jd_form.check_archive(data)
    stored = accept(data)
    check_template(stored)
    jd_form.assert_normalized(render_docx(stored, dict(SAMPLE_CONTEXT)))


def test_xml_part_over_2_mb() -> None:
    padded = with_body("<w:p/>" * (2 * MB // 6 + 1))
    assert len(padded) < 5 * MB  # сжатый файл проходит лимит загрузки
    with pytest.raises(AppError) as exc:
        jd_form.check_archive(padded)
    assert (exc.value.status, exc.value.detail) == (422, jd_form.XML_PART_TOO_BIG)
    assert "2 МБ" in exc.value.detail
    # .rels — тоже XML-часть
    big_rels = rebuild(make_docx(), {"word/_rels/footer9.xml.rels": b" " * (2 * MB + 1)})
    with pytest.raises(AppError) as exc:
        jd_form.check_archive(big_rels)
    assert exc.value.detail == jd_form.XML_PART_TOO_BIG
    jd_form.check_archive(rebuild(make_docx(), {"word/extra.xml": b" " * (2 * MB)}))  # ровно 2 МБ


def test_unpacked_over_20_mb() -> None:
    form = make_docx("{{ position }}")
    big = rebuild(form, {"word/media/image1.png": b"\0" * (20 * MB)})
    assert len(big) < 5 * MB
    with pytest.raises(AppError) as exc:
        jd_form.check_archive(big)
    assert (exc.value.status, exc.value.detail) == (422, jd_form.UNPACKED_TOO_BIG)
    assert "20 МБ" in exc.value.detail
    room = 20 * MB - sum(len(b) for b in members(form).values())
    jd_form.check_archive(rebuild(form, {"word/media/image1.png": b"\0" * room}))


def test_archive_check_does_not_parse_xml(monkeypatch: pytest.MonkeyPatch) -> None:
    """Лимиты — по оглавлению архива: части не читаются и не разбираются."""

    def forbidden(*args: object, **kw: object) -> bytes:
        raise AssertionError("часть архива читать не нужно")

    monkeypatch.setattr(zipfile.ZipFile, "read", forbidden)
    monkeypatch.setattr(zipfile.ZipFile, "open", forbidden)
    jd_form.check_archive(DEFAULT.read_bytes())


def test_not_a_zip_is_left_to_the_type_check() -> None:
    jd_form.check_archive(b"not a zip at all")  # сообщение о типе даёт check_file
    jd_form.check_archive(b"")


# --- допустимое содержимое (allowlist частей и связей) ---


def nested_field(outer: str = "REF") -> str:
    """Поле PAGE внутри кода поля outer (до separate)."""
    return (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        f"<w:r><w:instrText> {outer} </w:instrText></w:r>"
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
        "<w:r><w:instrText> \\h </w:instrText></w:r>"
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )


def test_hyperlink_relationships_only_to_web() -> None:
    """Внешняя связь-гиперссылка — только http, https, mailto (поле HYPERLINK — текст)."""
    for target in (" file:///etc/synt", "ftp://example.invalid/x", "synt.docx", "smb://synt/x"):
        rel = (
            f'<Relationship Id="rId900" Type="{RELS}/hyperlink" Target="{target}" '
            'TargetMode="External"/>'
        )
        assert reject(with_rel(rel)) == f"{BAD}{BAD_LINK}", target
    rel = (
        f'<Relationship Id="rId902" Type="{RELS}/hyperlink" '
        'Target="https://example.invalid/file:x" TargetMode="External"/>'
    )
    accept(with_rel(rel))


def test_external_relationships_other_than_hyperlink() -> None:
    for kind, target in (
        ("image", "https://example.invalid/synt.png"),
        ("subDocument", "file:///synt.docx"),
        ("frame", "https://example.invalid/"),
    ):
        rel = (
            f'<Relationship Id="rId906" Type="{RELS}/{kind}" Target="{target}" '
            'TargetMode="External"/>'
        )
        assert reject(with_rel(rel)) == f"{BAD}{EXTERNAL}", kind


def test_internal_relationship_types_are_allowlisted() -> None:
    for kind, reason in (
        ("subDocument", REL_TYPE),
        ("frame", REL_TYPE),
        ("hyperlink", REL_TYPE),  # гиперссылка — только внешняя
        ("oleObject", EMBEDDED),
        ("package", EMBEDDED),
        ("control", EMBEDDED),
        ("aFChunk", "внедрённый документ (altChunk)"),
    ):
        rel = f'<Relationship Id="rId907" Type="{RELS}/{kind}" Target="media/synt.png"/>'
        assert reject(with_rel(rel)) == BAD + reason, kind
    # внедрённый шрифт — отдельное понятное сообщение
    font = f'<Relationship Id="rId907" Type="{RELS}/font" Target="fonts/synt.odttf"/>'
    assert reject(with_rel(font)) == FONT_EMBED
    activex = "http://schemas.microsoft.com/office/2006/relationships/activeXControlBinary"
    rel = f'<Relationship Id="rId908" Type="{activex}" Target="activeX/x.bin"/>'
    assert reject(with_rel(rel)) == f"{BAD}{EMBEDDED}"


def test_internal_targets_stay_inside_package() -> None:
    for target in (
        "../../synt.xml",
        "../../../etc/synt",
        "file:///synt",
        "media\\synt.png",
        "%2E%2E/%2E%2E/synt.xml",
        "//synt-server/share/synt.png",  # адрес сетевого пути (RFC 3986), не часть пакета
        "///word/media/synt.png",
        "%2F%2Fsynt-server/synt.png",
    ):
        rel = f'<Relationship Id="rId909" Type="{RELS}/image" Target="{target}"/>'
        assert reject(with_rel(rel)) == f"{BAD}{OUTSIDE}", target
    # абсолютный внутренний адрес (/word/...) допустим по OPC — от корня пакета
    inside = f'<Relationship Id="rId910" Type="{RELS}/image" Target="/word/media/synt.png"/>'
    accept(with_rel(inside))


@pytest.mark.parametrize(
    "name",
    [
        "foo/bar.bin",
        "synt.xml",
        "other/synt.xml",
        "word/synt.html",
        "word/media/synt.exe",
        "customXml/synt.bin",
        "docProps/synt.xml",
        "word/_rels/synt.txt",
        "word/media/../../synt.png",
        "/word/media/synt.png",
    ],
)
def test_parts_outside_allowlist(name: str) -> None:
    """Имена частей — по allowlist исходного архива: посторонняя часть — отказ, даже если она
    ни на что не ссылается (нормализация её бы и так удалила)."""
    assert reject(rebuild(make_docx("{{ position }}"), {name: b"synt"})) == f"{BAD}{PART}"


def test_embedded_parts() -> None:
    for name in ("word/embeddings/Microsoft_Word_Document.docx", "WORD/Embeddings/synt.xlsx"):
        assert reject(rebuild(make_docx(), {name: b"synt"})) == f"{BAD}{EMBEDDED}", name


def test_validator_is_chosen_by_root() -> None:
    """Достижимая часть проверяется по своему корню, как бы ни называлась: Relationships —
    как связи, Types — только [Content_Types].xml; поля в ней нормализуются."""
    data = make_docx("{{ position }}")
    rels = (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="r1" Type="{RELS}/oleObject" Target="x.bin"/></Relationships>'
    ).encode()
    types = (
        b'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        b'<Default Extension="png" ContentType="image/png"/></Types>'
    )
    body = (
        f'<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f"{simple(' INCLUDETEXT x ')}</w:hdr>"
    ).encode()
    rel = f'<Relationship Id="rId950" Type="{RELS}/header" Target="synt.xml"/>'
    for part, reason in ((rels, f"{BAD}{EMBEDDED}"), (types, f"{BAD}{PART}")):
        assert reject(rebuild(with_rel(rel, data), {"word/synt.xml": part})) == reason
    out = accept(rebuild(with_rel(rel, data), {"word/synt.xml": body}))
    assert fields_left(out, "word/synt.xml") == []


def test_external_references_in_markup() -> None:
    # внешняя ссылка в разметке тела (VML) — отклоняется
    vml = (
        '<w:p><w:r><w:pict><v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" '
        'src="file:///synt.png"/></w:pict></w:r></w:p>'
    )
    assert reject(with_body(vml)) == f"{BAD}{EXTERNAL_REF}"
    # ссылка-фрагмент — допустима
    accept(with_body('<w:p xmlns:x="http://www.w3.org/1999/xlink"><w:r x:href="#a"/></w:p>'))


def test_alt_chunk_element() -> None:
    element = with_body(f'<w:altChunk xmlns:r="{REL_NS}" r:id="rId901"/>')
    assert reject(element) == f"{BAD}внедрённый документ (altChunk)"


def test_several_reasons_are_listed_once() -> None:
    data = rebuild(
        make_docx(),
        {"word/embeddings/synt.docx": b"synt", "word/embeddings/b.bin": b"x", "foo/bar.bin": b"x"},
    )
    assert reject(data) == f"{BAD}{EMBEDDED}, {PART}"


def test_ordinary_fields_are_normalized_and_pass() -> None:
    """Поля, которые прежде разрешались списком типов: номера страниц — наши поля, прочие
    (дата, оглавление, ссылки, гиперссылки) — текст результата."""
    xml = (
        simple(" PAGE ")
        + simple(" NUMPAGES ")
        + field(" SECTIONPAGES ")
        + field(' DATE \\@ "dd.MM.yyyy" ')
        + field(" createdate ")
        + field(' TOC \\o "1-3" \\h \\z \\u ')
        + field(" SEQ Таблица \\* ARABIC ")
        + field(" STYLEREF 1 \\s ")
        + field(" PAGE\\* MERGEFORMAT ")
        + simple(" HYPERLINK &quot;https://example.invalid/link&quot; ")
        + field(' HYPERLINK "mailto:synt@example.invalid" ')
        + field(' HYPERLINK \\l "synt-link" ')
        + simple(" REF synt_import \\h ")
    )
    out = accept(with_body(xml))
    assert fields_left(out) == ["PAGE", "NUMPAGES", "SECTIONPAGES", "PAGE"]
    assert text_of(out).startswith("x" * 13)


def test_word_like_form_passes() -> None:
    """Форма, как её сохраняет Word: стили, колонтитулы с номером страницы, нумерация,
    изображение, оглавление с полями в результате."""
    data = word_like_form()
    parts = members(data)
    assert any(n.startswith("word/media/") for n in parts)
    assert any(n.startswith("word/header") for n in parts)
    assert any(n.startswith("word/footer") for n in parts)
    jd_form.check_archive(data)
    stored = accept(data)
    check_template(stored)
    rendered = render_docx(stored, dict(SAMPLE_CONTEXT))
    jd_form.assert_normalized(rendered)
    footer = next(n for n in members(rendered) if n.startswith("word/footer"))
    assert fields_left(rendered, footer) == ["PAGE", "NUMPAGES"]  # номера страниц — поля


def test_broken_xml_is_422() -> None:
    data = rebuild(make_docx(), {"word/document.xml": b"<w:document><w:body>"})
    with pytest.raises(AppError) as exc:
        jd_form.normalize(data, NOW)
    assert exc.value.status == 422
    dtd = b'<?xml version="1.0"?><!DOCTYPE d [<!ENTITY e SYSTEM "file:///etc/passwd">]><d>&e;</d>'
    for name in ("word/synt.xml", "word/document.xml"):  # и в части, которая была бы удалена
        with pytest.raises(AppError) as exc:
            jd_form.normalize(rebuild(make_docx(), {name: dtd}), NOW)
        assert exc.value.status == 422
        with pytest.raises(AppError) as exc:
            jd_form.assert_normalized(rebuild(accept(make_docx()), {name: dtd}))
        assert exc.value.status == 422


def test_check_is_fast_on_large_parts() -> None:
    data = with_body(field(" PAGE ") * 20_000)
    started = time.perf_counter()
    accept(data)
    assert time.perf_counter() - started < 10


# --- свойства документа ---


def authored_form() -> bytes:
    doc = Document()
    doc.add_paragraph("{{ position }}")
    props = doc.core_properties
    props.author = AUTHOR
    props.last_modified_by = AUTHOR
    props.comments = f"{AUTHOR}: примечание"
    props.title = f"{AUTHOR} — форма"
    props.subject = AUTHOR
    props.keywords = AUTHOR
    props.category = "Синт-категория"
    buf = io.BytesIO()
    doc.save(buf)
    data = buf.getvalue()
    parts = members(data)
    tail = f"<Manager>{AUTHOR}</Manager><Company>{AUTHOR}</Company></Properties>".encode()
    custom = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/'
        'custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/'
        'docPropsVTypes"><property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" '
        f'name="Owner"><vt:lpwstr>{AUTHOR}</vt:lpwstr></property></Properties>'
    ).encode()
    rel = (
        f'<Relationship Id="rId90" Type="{RELS}/custom-properties" Target="docProps/custom.xml"/>'
    ).encode()
    override = (
        b'<Override PartName="/docProps/custom.xml" '
        b'ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>'
    )
    return rebuild(
        data,
        {
            "docProps/app.xml": parts["docProps/app.xml"].replace(b"</Properties>", tail),
            "docProps/custom.xml": custom,
            "_rels/.rels": parts["_rels/.rels"].replace(
                b"</Relationships>", rel + b"</Relationships>"
            ),
            "[Content_Types].xml": parts["[Content_Types].xml"].replace(
                b"</Types>", override + b"</Types>"
            ),
        },
    )


def test_authored_form_stored_and_rendered_without_author() -> None:
    stored = accept(authored_form())
    assert everywhere(stored, AUTHOR) == []
    rendered = render_docx(stored, dict(SAMPLE_CONTEXT))
    jd_form.assert_normalized(rendered)
    assert everywhere(rendered, AUTHOR) == []
    assert children(rendered, "docProps/core.xml") == [("created", STAMP), ("modified", STAMP)]


# --- основной документ ---


def package_rels(data: bytes, old: bytes, new: bytes) -> bytes:
    rels = members(data)["_rels/.rels"]
    assert old in rels
    return rebuild(data, {"_rels/.rels": rels.replace(old, new)})


def moved_main(target: str) -> bytes:
    """Основной документ перенесён из word/document.xml (связь officeDocument — на него)."""
    data = make_docx("{{ position }}")
    doc = members(data)["word/document.xml"]
    data = rebuild(data, {target: doc}, drop=("word/document.xml",))
    return package_rels(data, b'Target="word/document.xml"', f'Target="{target}"'.encode())


def test_main_document_must_be_word_document_xml() -> None:
    assert reject(moved_main("word/doc2.xml")) == f"{BAD}{MAIN}"
    assert reject(moved_main("main/document.xml")) == f"{BAD}{PART}"  # имя — до нормализации
    absolute = package_rels(
        make_docx("{{ position }}"), b'Target="word/document.xml"', b'Target="/word/document.xml"'
    )
    accept(absolute)  # /word/document.xml — тот же основной документ
    without = package_rels(make_docx(), b"/officeDocument", b"/officeDocumentX")
    assert reject(without) == f"{BAD}{REL_TYPE}, {MAIN}"
    no_rels = rebuild(make_docx(), {}, drop=("_rels/.rels",))
    assert MAIN in reject(no_rels)


# --- метки шаблона в кодах полей: поле собирается при подстановке ---


def test_jinja_in_field_codes_is_rejected() -> None:
    for xml in (
        field('{{ "INCLUDE" }}TEXT "file:///proc/1/environ"'),
        field(" {", '{ "INCLU" ~ "DETEXT" }} x'),  # метка разбита по w:instrText
        field("{% if true %}", "INCLUDETEXT{% endif %} x"),
        field(" {# примечание #} PAGE "),
        simple("{{ position }}"),
        field(" {{ legal_entity }} "),
    ):
        assert reject(with_body(xml)) == f"{BAD}{JINJA}", xml
    rel = (
        f'<Relationship Id="rId905" Type="{RELS}/hyperlink" '
        'Target="https://example.invalid/{{legal_entity}}" TargetMode="External"/>'
    )
    assert reject(with_rel(rel)) == f"{BAD}{JINJA}"  # с пробелами — ещё и BAD_LINK (R45)
    # метки в обычном тексте и в результате поля — можно
    accept(with_body(field(" PAGE ") + "<w:p><w:r><w:t>{{ x }}</w:t></w:r></w:p>"))


def test_rendered_sample_is_checked_too() -> None:
    """Разметка, собранная подстановкой образца (|safe вставляет XML как есть), — 422 в
    check_template: постусловие проверяется и на подставленном документе."""
    for markup, reason in (
        ('<w:fldSimple w:instr="INCLUDETEXT x"/>', jd_form.FIELD_MARKUP),
        ('<w:fldChar w:fldCharType="begin"/>', jd_form.FIELD_MARKUP),
        ('<w:ins w:author="a"/>', jd_form.PERSON_DATA),
    ):
        form = accept(make_docx("{{ '" + markup.replace("'", "\\'") + "'|safe }}"))
        with pytest.raises(AppError) as exc:
            check_template(form)
        assert (exc.value.status, exc.value.detail) == (422, BAD + reason), markup
    check_template(accept(make_docx("{{ '<w:fldSimple w:instr=\"PAGE\"/>'|safe }}")))


# --- код поля из нетекстовых элементов, дубли частей ---


def test_non_text_content_in_field_code_is_not_read() -> None:
    """Символы w:sym в коде поля — не код: поле становится текстом. Свойства, закладки и
    пометки правописания в коде поля (как сохраняет Word) — номер страницы остаётся полем."""
    syms = "".join(f'<w:sym w:font="Arial" w:char="{ord(c):04X}"/>' for c in "INCLUDETEXT")
    xml = (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        f"<w:r>{syms}</w:r>"
        '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )
    out = accept(with_body(xml))
    assert fields_left(out) == [] and b"w:sym" not in members(out)["word/document.xml"]
    ordinary = (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:noProof/></w:rPr>'
        '<w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:proofErr w:type="x"/>'
        '<w:bookmarkStart w:id="0" w:name="a"/><w:bookmarkEnd w:id="0"/>'
        '<w:r><w:rPr><w:b/></w:rPr><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:r><w:tab/><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )
    assert fields_left(accept(with_body(ordinary))) == ["PAGE"]


def test_case_insensitive_duplicates_are_rejected() -> None:
    data = make_docx("{{ position }}")
    parts = members(data)
    rels = parts["_rels/.rels"].replace(b'Target="word/document.xml"', b'Target="word/doc2.xml"')
    dup = rebuild(data, {"_RELS/.rels": rels, "word/doc2.xml": parts["word/document.xml"]})
    assert reject(dup) == f"{BAD}{PART}"
    twice = rebuild(data, {"WORD/document.xml": parts["word/document.xml"]})
    assert reject(twice) == f"{BAD}{PART}"


# --- тип media, привязка данных, типы содержимого ---

PNG = b"\x89PNG\r\n\x1a\n"


def png_image() -> bytes:
    """Настоящий PNG 4×4 (PIL): IHDR, IDAT, IEND."""
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (0, 120, 200)).save(buf, "PNG")
    return buf.getvalue()


def with_image(name: str, body: bytes, data: bytes | None = None) -> bytes:
    """Изображение name со связью image из основного документа."""
    target = name.removeprefix("word/")
    rel = f'<Relationship Id="rId960" Type="{RELS}/image" Target="{target}"/>'
    return rebuild(with_rel(rel, data), {name: body})


def test_media_magic_bytes_checked_against_extension() -> None:
    good = png_image()
    stored = accept(with_image("word/media/ok.png", good))
    assert members(stored)["word/media/ok.png"] == good
    # .png, но содержимое не PNG
    bad = rebuild(make_docx("{{ position }}"), {"word/media/fake.png": b"GIF89a synt"})
    assert reject(bad) == f"{BAD}{PART}"
    # media, начинающееся с '<' (XML/HTML под видом картинки)
    xmlish = rebuild(make_docx("{{ position }}"), {"word/media/x.png": b"<svg>synt</svg>"})
    assert reject(xmlish) == f"{BAD}{PART}"
    bom = rebuild(make_docx("{{ position }}"), {"word/media/x.png": b"\xef\xbb\xbf<svg/>"})
    assert reject(bom) == f"{BAD}{PART}"
    assert assert_rejected(rebuild(stored, {"word/media/ok.png": b"GIF89a"})) == f"{BAD}{PART}"


def test_svg_media_is_not_allowed() -> None:
    svg = b'<svg xmlns="http://www.w3.org/2000/svg"><image href="file:///synt"/></svg>'
    data = rebuild(make_docx("{{ position }}"), {"word/media/x.svg": svg})
    assert reject(data) == SVG_NOT_SUPPORTED


def test_wmf_and_emf_magic_bytes() -> None:
    placeable_wmf = b"\xd7\xcd\xc6\x9a" + b"\x00" * 40
    standard_wmf = b"\x01\x00\x09\x00" + b"\x00" * 40
    emf = b"\x01\x00\x00\x00" + b"\x00" * 36 + b" EMF" + b"\x00" * 8
    for name, body in (
        ("word/media/a.wmf", placeable_wmf),
        ("word/media/b.wmf", standard_wmf),
        ("word/media/c.emf", emf),
    ):
        accept(with_image(name, body))
    assert (
        reject(rebuild(make_docx("{{ position }}"), {"word/media/d.wmf": b"synt"}))
        == f"{BAD}{PART}"
    )


def test_content_types_media_default_must_be_image() -> None:
    data = make_docx("{{ position }}")
    ct = members(data)["[Content_Types].xml"]
    # Default для расширения bin как image — несогласованность, отклоняем
    override = b'<Default Extension="bin" ContentType="image/png"/>'
    hijack = rebuild(
        data,
        {
            "[Content_Types].xml": ct.replace(b"</Types>", override + b"</Types>"),
            "word/media/x.bin": PNG + b"\x00" * 16,
        },
    )
    assert reject(hijack) == f"{BAD}{PART}"


def test_content_types_override_xml_type_for_media_part() -> None:
    wml = (
        b'<Override PartName="/word/media/x.png" ContentType="application/vnd.openxmlformats-'
        b'officedocument.wordprocessingml.document.main+xml"/>'
    )
    data = with_image("word/media/x.png", png_image())
    ct = members(data)["[Content_Types].xml"]
    hijack = rebuild(data, {"[Content_Types].xml": ct.replace(b"</Types>", wml + b"</Types>")})
    assert reject(hijack) == f"{BAD}{PART}"


def test_data_binding_is_rejected() -> None:
    xml = (
        '<w:p><w:sdt><w:sdtPr><w:dataBinding w:xpath="/synt" '
        'w:storeItemID="{synt}"/></w:sdtPr><w:sdtContent><w:r><w:t>x</w:t></w:r></w:sdtContent>'
        "</w:sdt></w:p>"
    )
    assert reject(with_body(xml)) == f"{BAD}{DATA_BINDING}"


def test_sdt_inside_field_code_is_removed_with_the_code() -> None:
    xml = (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        "<w:sdt><w:sdtContent><w:r><w:instrText> INCLUDETEXT </w:instrText></w:r>"
        "</w:sdtContent></w:sdt>"
        '<w:r><w:instrText xml:space="preserve"> "file:///synt" </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )
    out = accept(with_body(xml))
    assert fields_left(out) == [] and b"sdt" not in members(out)["word/document.xml"]
    assert everywhere(out, "synt") == []


def test_part_names_are_case_insensitive() -> None:
    # основной документ и его роль распознаются при другом регистре имени части
    data = make_docx("{{ position }}")
    parts = members(data)
    renamed = rebuild(
        data,
        {"Word/Document.xml": parts["word/document.xml"]},
        drop=("word/document.xml",),
    )
    rels = members(renamed)["_rels/.rels"].replace(
        b'Target="word/document.xml"', b'Target="Word/Document.xml"'
    )
    accept(rebuild(renamed, {"_rels/.rels": rels}))
    # две части, различающиеся только регистром, — отказ
    dup = rebuild(data, {"word/Document.xml": parts["word/document.xml"]})
    assert reject(dup) == f"{BAD}{PART}"


def test_content_types_default_mappings_validated() -> None:
    data = make_docx("{{ position }}")
    ct = members(data)["[Content_Types].xml"]
    good = rebuild(
        data,
        {
            "[Content_Types].xml": ct.replace(
                b"</Types>", b'<Default Extension="png" ContentType="image/png"/></Types>'
            )
        },
    )
    accept(good)
    for mapping in (
        b'<Default Extension="bin" ContentType="image/png"/>',  # image/* для не-media
        b'<Default Extension="bin" ContentType="application/xml"/>',  # xml-тип для не-xml/rels
        b'<Default Extension="bin" ContentType="application/octet-stream"/>',  # иное — отказ
    ):
        hijack = rebuild(
            data, {"[Content_Types].xml": ct.replace(b"</Types>", mapping + b"</Types>")}
        )
        assert reject(hijack) == f"{BAD}{PART}", mapping


# --- целевой раунд (R38/R39): код поля, примечания и исправления, people ---

BEGIN = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
SEP_END = (
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>x</w:t></w:r>'
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
)
INC = '<w:r><w:instrText xml:space="preserve">INCLUDETEXT "file:///tmp/marker.txt"</w:instrText></w:r>'


def test_field_code_prefix_bypass_is_normalized() -> None:
    """Допустимое слово (PAGE) перед реальным INCLUDETEXT: поле — текст результата, кода нет."""
    a = (
        "<w:p>" + BEGIN + '<w:r><w:rPr><w:instrText xml:space="preserve">PAGE </w:instrText>'
        '</w:rPr><w:instrText xml:space="preserve">INCLUDETEXT "file:///tmp/marker.txt"'
        "</w:instrText></w:r>" + SEP_END + "</w:p>"
    )
    b = (
        "<w:p>"
        + BEGIN
        + '<w:r><x:instrText xmlns:x="urn:synt" xml:space="preserve">PAGE </x:instrText></w:r>'
        + INC
        + SEP_END
        + "</w:p>"
    )
    c = "<w:p>" + BEGIN + '<w:t xml:space="preserve">PAGE </w:t>' + INC + SEP_END + "</w:p>"
    for label, xml in (("A", a), ("B", b), ("C", c)):
        out = accept(with_body(xml))
        assert fields_left(out) == [], label
        assert everywhere(out, "marker") == [], label


def test_comments_are_removed_not_rejected() -> None:
    """Примечания удаляются (части, связи, якоря) — форма принимается."""
    comment = (
        '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>текст</w:t></w:r>'
        '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'
    )
    out = accept(with_body(comment))
    assert b"comment" not in members(out)["word/document.xml"] and "текст" in text_of(out)


def test_tracked_changes_rejected_with_clear_message() -> None:
    for mark in (
        '<w:ins w:id="1" w:author="Синт-Автор"><w:r><w:t>+</w:t></w:r></w:ins>',
        '<w:del w:id="2" w:author="Синт-Автор"><w:r><w:delText>-</w:delText></w:r></w:del>',
        '<w:p><w:pPr><w:rPr><w:rPrChange w:id="3" w:author="Синт-Автор"/></w:rPr></w:pPr></w:p>',
    ):
        xml = mark if mark.startswith("<w:p") else f"<w:p>{mark}</w:p>"
        detail = reject(with_body(xml))
        assert detail == REVISIONS_COMMENTS
        assert AUTHOR not in detail


def _people_part() -> bytes:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">'
        f'<w15:person w15:author="{AUTHOR}"><w15:presenceInfo w15:providerId="AD" '
        'w15:userId="S::synt-001@example.invalid"/></w15:person></w15:people>'
    ).encode()


def with_people(data: bytes | None = None) -> bytes:
    data = data or make_docx("{{ position }}")
    parts = members(data)
    dr = parts["word/_rels/document.xml.rels"].replace(
        b"</Relationships>",
        f'<Relationship Id="rId99" Type="{RELS}/people" Target="people.xml"/>'.encode()
        + b"</Relationships>",
    )
    ct = parts["[Content_Types].xml"].replace(
        b"</Types>",
        b'<Override PartName="/word/people.xml" ContentType="application/vnd.openxmlformats-'
        b'officedocument.wordprocessingml.people+xml"/></Types>',
    )
    return rebuild(
        data,
        {
            "word/people.xml": _people_part(),
            "word/_rels/document.xml.rels": dr,
            "[Content_Types].xml": ct,
        },
    )


def test_people_part_dropped() -> None:
    data = with_people()
    assert AUTHOR.encode() in members(data)["word/people.xml"]
    stored = accept(data)  # без исправлений форма допустима
    parts = members(stored)
    assert "word/people.xml" not in parts
    assert b"people.xml" not in parts["word/_rels/document.xml.rels"]
    assert b"people.xml" not in parts["[Content_Types].xml"]
    assert everywhere(stored, AUTHOR) == []
    rendered = render_docx(stored, dict(SAMPLE_CONTEXT))
    assert everywhere(rendered, AUTHOR) == []


def test_app_properties_replaced() -> None:
    data = make_docx("{{ position }}")
    app = members(data)["docProps/app.xml"]
    titled = app.replace(
        b"</Properties>",
        (
            f"<TitlesOfParts><vt:vector><vt:lpstr>{AUTHOR}</vt:lpstr></vt:vector>"
            "</TitlesOfParts></Properties>"
        ).encode(),
    )
    stored = accept(rebuild(data, {"docProps/app.xml": titled}))
    assert children(stored, "docProps/app.xml") == [("Application", jd_form.APPLICATION)]


def test_absolute_internal_target_allowed() -> None:
    data = make_docx("{{ position }}")
    rels = members(data)["word/_rels/document.xml.rels"].replace(
        b'Target="styles.xml"', b'Target="/word/styles.xml"'
    )
    stored = accept(rebuild(data, {"word/_rels/document.xml.rels": rels}))
    assert "word/styles.xml" in members(stored)


def test_fld_data_inside_fld_char_is_removed() -> None:
    xml = (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"><w:fldData xml:space="preserve">'
        "AAECAwQ=</w:fldData></w:fldChar></w:r>"
        '<w:r><w:instrText xml:space="preserve"> HYPERLINK \\l "_Toc1" </w:instrText></w:r>'
        + SEP_END
        + "</w:p>"
    )
    out = accept(with_body(xml))
    assert fields_left(out) == [] and everywhere(out, "AAECAwQ") == []


def with_attached_template(external: bool = True) -> bytes:
    data = make_docx("{{ position }}")
    mode = ' TargetMode="External"' if external else ""
    target = "file:///C:/synt/Blank.dotx" if external else "template.dotx"
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="rId1" Type="{RELS}/attachedTemplate" Target="{target}"{mode}/>'
        "</Relationships>"
    ).encode()
    settings = members(data).get("word/settings.xml", b"")
    replace = {"word/_rels/settings.xml.rels": rels}
    if settings:
        replace["word/settings.xml"] = settings.replace(
            b"</w:settings>", b'<w:attachedTemplate r:id="rId1"/></w:settings>'
        )
    return rebuild(data, replace)


def test_attached_template_sanitized_at_upload() -> None:
    """Порядок _prepared: нормализация снимает attachedTemplate, постусловие проверяет и
    хранятся уже нормализованные байты."""
    for external in (True, False):
        stored = accept(with_attached_template(external))
        parts = members(stored)
        assert b"attachedTemplate" not in parts.get("word/_rels/settings.xml.rels", b"")
        assert b"attachedTemplate" not in parts.get("word/settings.xml", b"")
        assert everywhere(stored, "synt") == [] and everywhere(stored, "template.dotx") == []


def test_label_info_part_allowed() -> None:
    data = make_docx("{{ position }}")
    parts = members(data)
    ct = parts["[Content_Types].xml"].replace(
        b"</Types>",
        b'<Override PartName="/docMetadata/LabelInfo.xml" '
        b'ContentType="application/vnd.ms-office.classificationlabels+xml"/></Types>',
    )
    rels = parts["_rels/.rels"].replace(
        b"</Relationships>",
        b'<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2020/02/'
        b'relationships/classificationlabels" Target="docMetadata/LabelInfo.xml"/></Relationships>',
    )
    label = (
        b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        b'<clbl:labelList xmlns:clbl="http://schemas.microsoft.com/office/2020/mipLabelMetadata"/>'
    )
    out = rebuild(
        data,
        {"[Content_Types].xml": ct, "_rels/.rels": rels, "docMetadata/LabelInfo.xml": label},
    )
    stored = accept(out)
    assert members(stored)["docMetadata/LabelInfo.xml"] == label
    check_template(stored)


def test_former_safe_field_types_become_text() -> None:
    """Типы, которые прежде разрешались списком (SYMBOL, LISTNUM, DOCPROPERTY, FORM* — и с
    w:ffData, как их пишет Word), — текст результата."""
    ff = '<w:ffData><w:name w:val="Text1"/><w:enabled/><w:textInput/></w:ffData>'
    xml = "".join(
        field(code)
        for code in (
            " SYMBOL 167 \\f Symbol ",
            " LISTNUM ",
            " AUTONUM ",
            " AUTONUMLGL ",
            " AUTONUMOUT ",
            ' DOCPROPERTY "Company" ',
            " FORMTEXT ",
            " FORMCHECKBOX ",
            " FORMDROPDOWN ",
        )
    ) + field(" FORMTEXT ").replace(
        'w:fldCharType="begin"/>', f'w:fldCharType="begin">{ff}</w:fldChar>'
    )
    out = accept(with_body(xml))
    assert fields_left(out) == [] and text_of(out).startswith("x" * 10)
    assert everywhere(out, "Text1") == []


def test_embedded_font_clear_message() -> None:
    data = rebuild(make_docx("{{ position }}"), {"word/fonts/font1.odttf": b"synt-font"})
    assert reject(data) == FONT_EMBED


# --- целевой раунд (R40): attachedTemplate снимается из любой .rels ---


_EMPTY_RELS = (
    b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    b'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    b"</Relationships>"
)


def _with_rel_in(data: bytes, rels_part: str, rel: str) -> bytes:
    body = members(data).get(rels_part) or _EMPTY_RELS
    patched = body.replace(b"</Relationships>", rel.encode() + b"</Relationships>")
    return rebuild(data, {rels_part: patched})


def test_attached_template_in_document_rels_not_stored() -> None:
    rel = (
        f'<Relationship Id="rIdT" Type="{RELS}/attachedTemplate" '
        'Target="file://///synt-server/share/Blank.dotx" TargetMode="External"/>'
    )
    data = _with_rel_in(make_docx("{{ position }}"), "word/_rels/document.xml.rels", rel)
    stored = accept(data)
    assert everywhere(stored, "attachedTemplate") == [] and everywhere(stored, "synt-server") == []
    # в обход нормализации attachedTemplate — недопустимый тип связи
    assert assert_rejected(_with_rel_in(stored, "word/_rels/document.xml.rels", rel)) == (
        f"{BAD}{EXTERNAL}"
    )


def test_attached_template_case_variant_settings_cleaned() -> None:
    """Часть настроек с другим регистром имени: w:attachedTemplate и связь снимаются."""
    base = make_docx("{{ position }}")
    parts = members(base)
    settings = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
        f'xmlns:r="{RELS}"><w:attachedTemplate r:id="rId1"/></w:settings>'
    ).encode()
    settings_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="rId1" Type="{RELS}/attachedTemplate" Target="x.dotx" '
        'TargetMode="External"/></Relationships>'
    ).encode()
    doc_rels = parts["word/_rels/document.xml.rels"].replace(
        b'Target="settings.xml"', b'Target="Settings.XML"'
    )
    data = rebuild(
        base,
        {
            "word/Settings.XML": settings,
            "word/_rels/Settings.XML.rels": settings_rels,
            "word/_rels/document.xml.rels": doc_rels,
        },
        drop=("word/settings.xml", "word/_rels/settings.xml.rels"),
    )
    stored = accept(data)
    assert everywhere(stored, "attachedTemplate") == []
    assert "word/Settings.XML" in members(stored)


def test_normal_dotx_form_passes_and_has_no_attached_template() -> None:
    stored = accept(with_attached_template(external=True))
    check_template(stored)
    assert everywhere(stored, "attachedTemplate") == [] and everywhere(stored, "synt") == []


# --- нормализация полей (R42): LibreOffice видит только поля, выпущенные нами ---

NOW = datetime(2026, 11, 2, 9, 30, tzinfo=UTC)
W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
FIELD_LOCAL = frozenset({"fldChar", "instrText", "delInstrText", "fldSimple", "fldData", "ffData"})


def _xml_parts(data: bytes) -> dict[str, Any]:
    return {
        name: ElementTree.fromstring(body)
        for name, body in members(data).items()
        if name.lower().endswith((".xml", ".rels"))
    }


def fields_left(data: bytes, part: str | None = None) -> list[str]:
    """Разметка полей в XML-частях (part — только в одной): номер страницы, выпущенный
    нормализацией (`<w:fldSimple w:instr="PAGE">` и только этот атрибут), — его instr; любая
    иная разметка поля — её локальное имя с пометкой «?»."""
    out: list[str] = []
    for name, root in _xml_parts(data).items():
        if part is not None and name != part:
            continue
        for el in root.iter():
            local = el.tag.rsplit("}", 1)[-1]
            if local not in FIELD_LOCAL:
                continue
            instr = el.attrib.get(W_NS + "instr")
            ours = el.tag == W_NS + "fldSimple" and list(el.attrib) == [W_NS + "instr"]
            out.append(str(instr) if ours else f"{local}?")
    return out


def text_of(data: bytes, part: str = "word/document.xml") -> str:
    """Текст w:t части (как его видит читатель документа)."""
    root = ElementTree.fromstring(members(data)[part])
    return "".join(el.text or "" for el in root.iter(W_NS + "t"))


def everywhere(data: bytes, needle: str) -> list[str]:
    return sorted(n for n, b in members(data).items() if needle.encode() in b)


HIDE = "INCLUDETEXT &quot;file:///tmp/synt.txt&quot; "


@pytest.mark.parametrize(
    "xml",
    [
        field(' INCLUDETEXT "file:///proc/1/environ" '),
        field(" INCLU", 'DEPICTURE "file:///proc/self/environ" \\d '),
        field(' INCLUDE "C:\\\\synt.docx"'),
        simple("IMPORT &quot;file:///synt.png&quot;"),
        simple(" LINK Excel.Sheet.12 &quot;C:\\\\synt.xlsx&quot; &quot;Лист1&quot; \\a "),
        simple(" DDE Excel &quot;synt.xlsx&quot; "),
        field("\tddeauto ", 'cmd "/c synt"'),
        simple(" MERGEFIELD synt_name "),
        field(" = 2 + 2 "),
        field(' QUOTE "synt" '),
        field(" synt_bookmark "),
        field(" PAGEX "),
        field("   "),
        simple("HYPERLINK &quot;file:///etc/synt&quot;"),
        field(' HYPERLINK "\\\\\\\\synt-server\\\\share" '),
        field(' HYPERLINK "https://example.invalid" '),
        field(' DOCPROPERTY "Company" '),
        field(' DATE \\@ "dd.MM.yyyy" '),
        field(' TOC \\o "1-3" \\h \\z \\u '),
        field(" PAGE \\* roman "),  # не только номер страницы арабскими цифрами — текст
        field(' PAGE "smb://synt-server/share/x" '),
    ],
)
def test_other_fields_become_their_result_text(xml: str) -> None:
    """Любое поле, кроме номера страницы, — его результат обычным текстом: кода поля и его
    разметки в форме нет (включая прежде отклоняемые INCLUDETEXT, LINK, DDE, MERGEFIELD…)."""
    out = jd_form.normalize(with_body(xml), NOW)
    assert fields_left(out) == []
    assert "x" in text_of(out)
    document = members(out)["word/document.xml"]
    for value in ("environ", "synt", "Лист1", "cmd", "MERGE", "QUOTE", "PAGEX", "Company"):
        assert value.encode() not in document, value


def test_page_number_fields_stay_dynamic() -> None:
    """Код, строго прочитанный как PAGE / NUMPAGES / SECTIONPAGES (с \\* MERGEFORMAT /
    \\* Arabic), — наш `<w:fldSimple w:instr="…">` с результатом поля внутри."""
    xml = (
        field(" PAGE ")
        + field(" NUMPAGES ")
        + field(" SECTIONPAGES ")
        + field(" PAGE   \\* MERGEFORMAT ")
        + field(" PAGE  \\* Arabic  \\* MERGEFORMAT ")
        + field(" page ")
        + field(" NUM", "PAGES ")  # код разбит по нескольким w:instrText
        + simple(" PAGE ")
        + simple("NUMPAGES \\* MERGEFORMAT")
    )
    out = jd_form.normalize(with_body(xml), NOW)
    expected = ["PAGE", "NUMPAGES", "SECTIONPAGES", "PAGE", "PAGE", "PAGE", "NUMPAGES"]
    assert fields_left(out) == [*expected, "PAGE", "NUMPAGES"]
    assert text_of(out) == "x" * 9 + "{{ position }}"
    root = ElementTree.fromstring(members(out)["word/document.xml"])
    for simple_el in root.iter(W_NS + "fldSimple"):
        assert [c.tag for c in simple_el] == [W_NS + "r"]  # результат поля — внутри


def _prefixed(hidden: str, visible: str = "PAGE ") -> list[str]:
    """Сложное поле: видимый проверке код visible и спрятанный префикс hidden в разных обёртках
    (пробы R38/R41: LibreOffice читает обёртки *Pr прозрачно)."""
    code = f'<w:r><w:instrText xml:space="preserve">{visible}</w:instrText></w:r>'
    return [
        "<w:p>" + BEGIN + f'<w:r><w:rPr><w:t xml:space="preserve">{hidden}</w:t></w:rPr>'
        f'<w:instrText xml:space="preserve">{visible}</w:instrText></w:r>' + SEP_END + "</w:p>",
        "<w:p>" + BEGIN + f'<x:hidePr xmlns:x="urn:synt"><w:r><w:t xml:space="preserve">{hidden}'
        "</w:t></w:r></x:hidePr>" + code + SEP_END + "</w:p>",
        "<w:p>" + BEGIN + '<w:smartTag w:uri="urn:s" w:element="e"><w:smartTagPr><w:r>'
        f'<w:t xml:space="preserve">{hidden}</w:t></w:r></w:smartTagPr>{code}</w:smartTag>'
        + SEP_END
        + "</w:p>",
        "<w:p>"
        + BEGIN
        + f'<w:r><x:fldData xmlns:x="urn:synt">{hidden}</x:fldData></w:r>'
        + code
        + SEP_END
        + "</w:p>",
        "<w:p>" + BEGIN + f'<x:wrap xmlns:x="urn:synt"><w:r><w:t xml:space="preserve">{hidden}'
        "</w:t></w:r></x:wrap>" + code + SEP_END + "</w:p>",
        "<w:p>"
        + BEGIN
        + f'<w:r><x:instrText xmlns:x="urn:synt">{hidden}</x:instrText></w:r>'
        + code
        + SEP_END
        + "</w:p>",
        "<w:p>" + BEGIN + f'<w:t xml:space="preserve">{hidden}</w:t>' + code + SEP_END + "</w:p>",
        "<w:p>" + BEGIN + f'<w:r><w:instrText xml:space="preserve">{hidden}</w:instrText>'
        f'<w:t xml:space="preserve">{hidden}</w:t></w:r>' + code + SEP_END + "</w:p>",
    ]


@pytest.mark.parametrize("hidden", [HIDE, "HYPERLINK "])
def test_code_not_strictly_readable_is_flattened(hidden: str) -> None:
    """Код поля с текстом вне {W}instrText в {W}r абзаца не читается строго: поле становится
    текстом своего результата, спрятанный код удаляется вместе с кодом поля."""
    for xml in _prefixed(hidden):
        out = jd_form.normalize(with_body(xml), NOW)
        assert fields_left(out) == [], xml
        assert everywhere(out, "synt.txt") == [] and everywhere(out, "HYPERLINK") == [], xml
        assert text_of(out).startswith("x"), xml


def test_hidden_hyperlink_with_visible_page_code_has_no_link() -> None:
    """Проба R41 (smb://): спрятанный HYPERLINK и видимый код `PAGE "smb://…"` — ни поля, ни
    адреса в форме."""
    for visible in ("PAGE &quot;smb://synt-server/share/x&quot;", "PAGE"):
        for xml in _prefixed("HYPERLINK ", visible):
            out = jd_form.normalize(with_body(xml), NOW)
            assert fields_left(out) == [], xml
            assert everywhere(out, "smb:") == [] and everywhere(out, "synt-server") == []


def test_field_without_separate_becomes_nothing() -> None:
    no_result = (
        "<w:p>" + BEGIN + '<w:r><w:instrText xml:space="preserve"> INCLUDETEXT x </w:instrText>'
        '</w:r><w:r><w:t>синт-код</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
        "<w:r><w:t>после</w:t></w:r></w:p>"
    )
    out = jd_form.normalize(with_body(no_result), NOW)
    assert fields_left(out) == []
    assert text_of(out).startswith("после") and "синт-код" not in text_of(out)
    # незавершённое поле: всё после begin — код поля
    unterminated = (
        "<w:p>" + BEGIN + '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r></w:p>'
    )
    out = jd_form.normalize(with_body(unterminated + "<w:p><w:r><w:t>синт</w:t></w:r></w:p>"), NOW)
    assert fields_left(out) == [] and "синт" not in text_of(out)


def test_stray_field_markup_is_removed() -> None:
    """instrText, fldChar, fldData, ffData вне полей и в любом пространстве имён удаляются;
    fldSimple в чужом пространстве имён или с instr не из WordprocessingML — заменяется своим
    содержимым."""
    xml = (
        '<w:p><w:r><w:instrText xml:space="preserve"> INCLUDETEXT synt </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/><w:t>a</w:t></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
        '<w:r><w:fldData xml:space="preserve">c3ludA==</w:fldData><w:ffData><w:name w:val="synt"/>'
        "</w:ffData><w:t>b</w:t></w:r>"
        '<x:fldSimple xmlns:x="urn:synt" x:instr=" PAGE "><w:r><w:t>c</w:t></w:r></x:fldSimple>'
        '<w:fldSimple instr=" PAGE "><w:r><w:t>d</w:t></w:r></w:fldSimple>'
        '<w:fldSimple xmlns:x="urn:synt" x:instr=\' INCLUDETEXT "file:///synt" \' '
        'w:instr=" PAGE "><w:r><w:t>e</w:t></w:r></w:fldSimple>'
        '<w:r><x:fldChar xmlns:x="urn:synt" x:fldCharType="begin"/></w:r>'
        '<w:r><w:fldChar w:fldCharType="start"/><w:t>f</w:t></w:r>'
        '<w:r><x:delInstrText xmlns:x="urn:synt">synt</x:delInstrText></w:r></w:p>'
    )
    out = jd_form.normalize(with_body(xml), NOW)
    assert fields_left(out) == []
    assert text_of(out).startswith("abcde")
    assert everywhere(out, "synt") == []


def test_nested_fields_are_flattened() -> None:
    """Вложенные поля: поле в коде другого — удаляется вместе с кодом; поля в результате
    (ссылки оглавления) — текст своего результата."""
    out = jd_form.normalize(with_body(nested_field("INCLUDETEXT")), NOW)
    assert fields_left(out) == []
    toc = (
        "<w:p>" + BEGIN + '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" </w:instrText>'
        '</w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        + field(' HYPERLINK \\l "_Toc1" ')[5:-6]  # поле внутри абзаца, без своего w:p
        + field(" PAGEREF _Toc1 \\h ")[5:-6]
        + field(" PAGE ")[5:-6]  # номер страницы в результате другого поля — тоже наш
        + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )
    out = jd_form.normalize(with_body(toc), NOW)
    assert fields_left(out) == ["PAGE"]
    assert text_of(out).startswith("xxx")
    # номер страницы в коде другого поля (IF { PAGE } = 1 …) — удаляется вместе с кодом
    inside = (
        "<w:p>"
        + BEGIN
        + '<w:r><w:instrText xml:space="preserve"> IF </w:instrText></w:r>'
        + field(" PAGE ")[5:-6]
        + '<w:r><w:instrText xml:space="preserve"> = 1 "synt" </w:instrText></w:r>'
        + SEP_END
        + "</w:p>"
    )
    out = jd_form.normalize(with_body(inside), NOW)
    assert fields_left(out) == [] and everywhere(out, "synt") == []


def test_fields_in_headers_and_footers_are_normalized() -> None:
    data = word_like_form()
    parts = members(data)
    header = next(n for n in parts if n.startswith("word/header"))
    body = parts[header].replace(
        b"</w:hdr>", (simple(" INCLUDEPICTURE synt ") + field(" PAGE ")).encode() + b"</w:hdr>"
    )
    out = jd_form.normalize(rebuild(data, {header: body}), NOW)
    assert fields_left(out, header) == ["PAGE", "PAGE"]
    assert everywhere(out, "INCLUDEPICTURE") == []


def test_word_like_form_keeps_page_numbers() -> None:
    """Форма «как из Word»: номера страниц в колонтитулах остаются полями (наш fldSimple),
    оглавление, ссылки и дата — текстом своего результата."""
    out = jd_form.normalize(word_like_form(), NOW)
    parts = members(out)
    footer = next(n for n in parts if n.startswith("word/footer") and n.endswith(".xml"))
    header = next(n for n in parts if n.startswith("word/header") and n.endswith(".xml"))
    assert fields_left(out, footer) == ["PAGE", "NUMPAGES"]
    assert fields_left(out, header) == ["PAGE"]
    assert fields_left(out, "word/document.xml") == []
    assert "Общие положения" in text_of(out)
    assert b'<w:fldSimple w:instr="PAGE">' in parts[footer]
    images = [n for n in members(word_like_form()) if n.startswith("word/media/")]
    assert images and all(parts[n] == members(word_like_form())[n] for n in images)


def test_default_form_document_is_kept_byte_for_byte() -> None:
    """Часть без полей и прочего, что меняет нормализация, хранится как была."""
    data = DEFAULT.read_bytes()
    out = jd_form.normalize(data, NOW)
    assert members(out)["word/document.xml"] == members(data)["word/document.xml"]
    assert fields_left(out) == []


def test_normalize_is_fast_on_hostile_parts() -> None:
    """Много полей, глубоко вложенные поля и fldSimple — линейное время."""
    flat = with_body(field(" PAGE ") * 20_000)
    deep = with_body(
        "<w:p>"
        + BEGIN * 20_000
        + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' * 20_000
        + "</w:p>"
    )
    nested = '<w:fldSimple w:instr="PAGE">' * 200 + "</w:fldSimple>" * 200
    simples = with_body(("<w:p>" + nested + "</w:p>") * 200)
    for data in (flat, deep, simples):
        started = time.perf_counter()
        out = jd_form.normalize(data, NOW)
        assert time.perf_counter() - started < 5
        assert all(f == "PAGE" for f in fields_left(out))
    # глубже 256 уровней lxml не разбирает: повреждённый файл, а не зависание
    too_deep = with_body(
        "<w:p>" + '<w:fldSimple w:instr="PAGE">' * 5_000 + "</w:fldSimple>" * 5_000 + "</w:p>"
    )
    started = time.perf_counter()
    with pytest.raises(AppError) as exc:
        jd_form.normalize(too_deep, NOW)
    assert exc.value.status == 422 and time.perf_counter() - started < 5


# --- нормализация метаданных и людей (R42) ---

STAMP = "2026-11-02T09:30:00Z"


def children(data: bytes, part: str) -> list[tuple[str, str]]:
    """Дочерние элементы корня части: (локальное имя, текст)."""
    root = ElementTree.fromstring(members(data)[part])
    return [(el.tag.rsplit("}", 1)[-1], el.text or "") for el in root]


def with_parts(data: bytes, parts: dict[str, bytes], rels: dict[str, str], ct: str = "") -> bytes:
    """Части parts, связи rels ({имя .rels: элементы Relationship}) и Override в
    [Content_Types].xml (ct)."""
    current = members(data)
    replace = dict(parts)
    for rels_part, rel in rels.items():
        body = current.get(rels_part) or _EMPTY_RELS
        replace[rels_part] = body.replace(b"</Relationships>", rel.encode() + b"</Relationships>")
    if ct:
        replace["[Content_Types].xml"] = current["[Content_Types].xml"].replace(
            b"</Types>", ct.encode() + b"</Types>"
        )
    return rebuild(data, replace)


def _comments_parts() -> tuple[dict[str, bytes], str, str]:
    w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'
    w15 = 'xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"'
    parts = {
        "word/comments.xml": (
            f'<w:comments {w}><w:comment w:id="0" w:author="{AUTHOR}" w:initials="СА">'
            "<w:p><w:r><w:t>синт-примечание</w:t></w:r></w:p></w:comment></w:comments>"
        ).encode(),
        "word/commentsExtended.xml": (
            f'<w15:commentsEx {w15}><w15:commentEx w15:paraId="1" w15:done="0"/></w15:commentsEx>'
        ).encode(),
        "word/commentsIds.xml": (
            b'<w16cid:commentsIds xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/'
            b'wordml/cid"><w16cid:commentId w16cid:paraId="1" w16cid:durableId="2"/>'
            b"</w16cid:commentsIds>"
        ),
        "word/commentsExtensible.xml": (
            b'<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/'
            b'2018/wordml/cex"><w16cex:commentExtensible w16cex:durableId="2"/>'
            b"</w16cex:commentsExtensible>"
        ),
        "customXml/item9.xml": (
            '<p:properties xmlns:p="http://schemas.microsoft.com/office/2006/metadata/properties">'
            f"<Owner><UserInfo><DisplayName>{AUTHOR}</DisplayName></UserInfo></Owner>"
            "</p:properties>"
        ).encode(),
        "word/people.xml": _people_part(),
    }
    ms = "http://schemas.microsoft.com/office"
    rels = (
        f'<Relationship Id="rIdC1" Type="{RELS}/comments" Target="comments.xml"/>'
        f'<Relationship Id="rIdC2" Type="{ms}/2011/relationships/commentsExtended" '
        'Target="commentsExtended.xml"/>'
        f'<Relationship Id="rIdC3" Type="{ms}/2016/09/relationships/commentsIds" '
        'Target="commentsIds.xml"/>'
        f'<Relationship Id="rIdC4" Type="{ms}/2018/08/relationships/commentsExtensible" '
        'Target="commentsExtensible.xml"/>'
        f'<Relationship Id="rIdC5" Type="{RELS}/customXml" Target="../customXml/item9.xml"/>'
        f'<Relationship Id="rIdC6" Type="{ms}/2011/relationships/people" Target="people.xml"/>'
    )
    wml = "application/vnd.openxmlformats-officedocument.wordprocessingml"
    ct = "".join(
        f'<Override PartName="/word/{n}.xml" ContentType="{wml}.{n}+xml"/>'
        for n in ("comments", "commentsExtended", "commentsIds", "commentsExtensible", "people")
    )
    return parts, rels, ct


def test_core_and_app_properties_are_fresh() -> None:
    """core.xml — только даты создания и изменения (время загрузки), app.xml — только
    Application «Расчёт численности»; custom.xml и эскиз удаляются со связями и Override."""
    data = authored_form()
    assert any(AUTHOR.encode() in body for body in members(data).values())
    out = jd_form.normalize(data, NOW)
    parts = members(out)
    assert children(out, "docProps/core.xml") == [("created", STAMP), ("modified", STAMP)]
    assert children(out, "docProps/app.xml") == [("Application", jd_form.APPLICATION)]
    assert everywhere(out, AUTHOR) == []
    assert not any(
        n.casefold().startswith(("docprops/thumbnail", "docprops/custom")) for n in parts
    )
    for part in ("_rels/.rels", "[Content_Types].xml"):
        assert b"thumbnail" not in parts[part] and b"custom" not in parts[part], part
    props = Document(io.BytesIO(out)).core_properties
    assert (props.author, props.last_modified_by, props.title, props.category) == ("",) * 4
    assert props.created == props.modified == NOW
    assert parts["word/document.xml"] == members(data)["word/document.xml"]
    ct = parts["[Content_Types].xml"]
    assert (
        ct.count(b'PartName="/docProps/core.xml"') == ct.count(b'PartName="/docProps/app.xml"') == 1
    )
    assert zipfile.ZipFile(io.BytesIO(out)).testzip() is None


def test_property_parts_with_other_names_are_replaced() -> None:
    """core.xml по связи с другим регистром имени (docProps/Core.xml) — удаляется, на его место
    канонический docProps/core.xml."""
    doc = Document()
    doc.add_paragraph("{{ position }}")
    doc.core_properties.author = AUTHOR
    buf = io.BytesIO()
    doc.save(buf)
    parts = members(buf.getvalue())
    renamed = rebuild(
        buf.getvalue(),
        {
            "docProps/Core.xml": parts["docProps/core.xml"],
            "_rels/.rels": parts["_rels/.rels"].replace(b"docProps/core.xml", b"docProps/Core.xml"),
            "[Content_Types].xml": parts["[Content_Types].xml"].replace(
                b"/docProps/core.xml", b"/docProps/Core.xml"
            ),
        },
        drop=("docProps/core.xml",),
    )
    out = jd_form.normalize(renamed, NOW)
    assert everywhere(out, AUTHOR) == []
    assert [n for n in members(out) if n.casefold() == "docprops/core.xml"] == ["docProps/core.xml"]
    assert b"Core.xml" not in members(out)["[Content_Types].xml"]


def test_comments_people_and_custom_xml_are_dropped() -> None:
    """Примечания (все четыре части), word/people.xml, части customXml — удаляются вместе со
    связями и Override; якоря примечаний в тексте — тоже. Форма с примечаниями не отклоняется."""
    parts, rels, ct = _comments_parts()
    anchors = (
        '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>текст</w:t></w:r>'
        '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>'
    )
    data = with_parts(with_body(anchors), parts, {"word/_rels/document.xml.rels": rels}, ct)
    out = jd_form.normalize(data, NOW)
    kept = members(out)
    assert not any(n.casefold().startswith(("word/comments", "customxml/")) for n in kept)
    assert "word/people.xml" not in kept
    for part in ("word/_rels/document.xml.rels", "[Content_Types].xml"):
        for word in (b"comments", b"people", b"customXml"):
            assert word not in kept[part], (part, word)
    assert everywhere(out, AUTHOR) == [] and everywhere(out, "СА") == []
    assert b"comment" not in kept["word/document.xml"]
    assert "текст" in text_of(out)


def test_orphan_parts_are_dropped() -> None:
    """Части, недостижимые по связям от _rels/.rels, в форму не попадают (с их .rels)."""
    parts, _, _ = _comments_parts()
    orphan_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="r1" Type="{RELS}/image" Target="media/synt.png"/></Relationships>'
    ).encode()
    orphan_xml = f"<synt><name>{AUTHOR}</name></synt>".encode()
    data = rebuild(
        make_docx("{{ position }}"),
        {**parts, "word/synt.xml": orphan_xml, "word/_rels/synt.xml.rels": orphan_rels},
    )
    out = jd_form.normalize(data, NOW)
    kept = set(members(out))
    assert not kept & {*parts, "word/synt.xml", "word/_rels/synt.xml.rels"}
    assert everywhere(out, AUTHOR) == []
    assert {"word/document.xml", "word/styles.xml", "word/_rels/document.xml.rels"} <= kept


def test_person_attributes_and_permissions_are_removed() -> None:
    """Атрибуты author / initials / ed / edGrp / userId / providerId (любое пространство имён)
    удаляются из всех частей; permStart / permEnd — из текста."""
    xml = (
        f'<w:p><w:permStart w:id="6" w:ed="{AUTHOR}" w:edGrp="everyone"/>'
        '<w:r><w:t>синт</w:t></w:r><w:permEnd w:id="6"/></w:p>'
        f'<w:p xmlns:x="urn:synt" x:initials="СА" x:userId="S::synt-001@example.invalid" '
        'x:providerId="AD" x:keep="1"><w:r><w:t>да</w:t></w:r></w:p>'
    )
    out = jd_form.normalize(with_body(xml), NOW)
    document = members(out)["word/document.xml"]
    for value in (AUTHOR, "СА", "synt-001", "everyone", "permStart", "permEnd", "providerId"):
        assert value.encode() not in document, value
    assert b'x:keep="1"' in document and "синтда" in text_of(out)


@pytest.mark.parametrize(
    "xml",
    [
        f'<w:p><w:ins w:id="1" w:author="{AUTHOR}"><w:r><w:t>+</w:t></w:r></w:ins></w:p>',
        '<w:tbl><w:tr><w:tblPrEx><w:tblPrExChange w:id="1" w:author="a"><w:tblPrEx/>'
        "</w:tblPrExChange></w:tblPrEx><w:tc><w:p/></w:tc></w:tr></w:tbl>",
        '<w:tbl><w:tr><w:tc><w:tcPr><w:cellIns w:id="2" w:author="a"/></w:tcPr><w:p/></w:tc>'
        "</w:tr></w:tbl>",
        '<w:tbl><w:tr><w:tc><w:tcPr><w:cellMerge w:id="3" w:author="a" w:vMerge="cont"/>'
        "</w:tcPr><w:p/></w:tc></w:tr></w:tbl>",
        '<w:p><w:customXmlInsRangeStart w:id="4" w:author="a"/>'
        '<w:customXmlInsRangeEnd w:id="4"/></w:p>',
        '<w:p><w:moveFromRangeStart w:id="5" w:name="m" w:author="a"/>'
        '<w:moveFromRangeEnd w:id="5"/></w:p>',
        '<w:p xmlns:x="urn:synt"><w:r x:author="a"><w:t>t</w:t></w:r></w:p>',
        '<w:p><w:del w:id="2"><w:r><w:delText>-</w:delText></w:r></w:del></w:p>',  # без автора
        # исправление в коде поля: проверяется до нормализации полей
        "<w:p>" + BEGIN + '<w:ins w:id="7" w:author="a"><w:r><w:instrText> PAGE </w:instrText>'
        "</w:r></w:ins>" + SEP_END + "</w:p>",
    ],
)
def test_tracked_changes_are_rejected_before_normalization(xml: str) -> None:
    """Исправления меняют текст — не принимаются автоматически: любой элемент с атрибутом
    author (любое пространство имён) после удаления частей примечаний или тег исправления —
    422 с понятным сообщением, без значений из файла."""
    with pytest.raises(AppError) as exc:
        jd_form.normalize(with_body(xml), NOW)
    assert (exc.value.status, exc.value.detail) == (422, REVISIONS_COMMENTS)


def test_authors_in_dropped_parts_do_not_reject() -> None:
    """author в частях примечаний и people (они удаляются) — не повод для отказа."""
    parts, rels, ct = _comments_parts()
    data = with_parts(
        make_docx("{{ position }}"), parts, {"word/_rels/document.xml.rels": rels}, ct
    )
    out = jd_form.normalize(data, NOW)
    assert everywhere(out, AUTHOR) == []


def test_settings_are_normalized() -> None:
    """Настройки без пути шаблона, переменных документа, rsid и защиты; прочее — как было."""
    data = with_attached_template()
    settings = members(data)["word/settings.xml"].replace(
        b"</w:settings>",
        (
            f'<w:docVars><w:docVar w:name="synt" w:val="{AUTHOR}"/></w:docVars>'
            '<w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>'
        ).encode(),
    )
    out = jd_form.normalize(rebuild(data, {"word/settings.xml": settings}), NOW)
    names = [name for name, _ in children(out, "word/settings.xml")]
    for gone in ("attachedTemplate", "docVars", "rsids", "documentProtection"):
        assert gone not in names, gone
    assert {"zoom", "defaultTabStop", "compat"} <= set(names)
    assert everywhere(out, AUTHOR) == [] and everywhere(out, "attachedTemplate") == []
    assert everywhere(out, "synt") == []


def test_attached_template_relationship_removed_from_any_rels() -> None:
    rel = (
        f'<Relationship Id="rIdT" Type="{RELS}/attachedTemplate" '
        'Target="file://///synt-server/share/Blank.dotx" TargetMode="External"/>'
    )
    for part in ("_rels/.rels", "word/_rels/document.xml.rels", "word/_rels/styles.xml.rels"):
        out = jd_form.normalize(_with_rel_in(make_docx("{{ position }}"), part, rel), NOW)
        assert everywhere(out, "synt-server") == [] and everywhere(out, "attachedTemplate") == []
    nested = (
        '<x:w xmlns:x="urn:synt"><Relationship xmlns="http://schemas.openxmlformats.org/'
        f'package/2006/relationships" Id="rIdN" Type="{RELS}/attachedTemplate" '
        'Target="file:///synt" TargetMode="External"/></x:w>'
    )
    out = jd_form.normalize(
        _with_rel_in(make_docx("{{ position }}"), "word/_rels/document.xml.rels", nested), NOW
    )
    assert everywhere(out, "attachedTemplate") == [] and everywhere(out, "urn:synt") == []


def test_default_form_normalized() -> None:
    """Типовая форма: без эскиза и customXml, свойства новые, тело байт в байт."""
    data = DEFAULT.read_bytes()
    before, out = members(data), members(jd_form.normalize(data, NOW))
    assert set(before) - set(out) == {
        "docProps/thumbnail.jpeg",
        "customXml/item1.xml",
        "customXml/itemProps1.xml",
        "customXml/_rels/item1.xml.rels",
    }
    assert set(out) <= set(before)
    for name in ("word/document.xml", "word/styles.xml", "word/numbering.xml"):
        assert out[name] == before[name], name


def test_label_info_and_absolute_targets_are_kept() -> None:
    data = make_docx("{{ position }}")
    parts = members(data)
    label = (
        b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        b'<clbl:labelList xmlns:clbl="http://schemas.microsoft.com/office/2020/mipLabelMetadata"/>'
    )
    rel = (
        '<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2020/02/'
        'relationships/classificationlabels" Target="/docMetadata/LabelInfo.xml"/>'
    )
    doc_rels = parts["word/_rels/document.xml.rels"].replace(
        b'Target="styles.xml"', b'Target="/word/styles.xml"'
    )
    data = with_parts(
        rebuild(data, {"word/_rels/document.xml.rels": doc_rels}),
        {"docMetadata/LabelInfo.xml": label},
        {"_rels/.rels": rel},
        '<Override PartName="/docMetadata/LabelInfo.xml" '
        'ContentType="application/vnd.ms-office.classificationlabels+xml"/>',
    )
    kept = members(jd_form.normalize(data, NOW))
    assert kept["docMetadata/LabelInfo.xml"] == label
    assert kept["word/styles.xml"] == parts["word/styles.xml"]
    assert b"/word/styles.xml" in kept["word/_rels/document.xml.rels"]


# --- постусловие assert_normalized (R42): на сохраняемой форме и на каждой ДИ ---


def test_postcondition_accepts_normalized_and_rendered_forms() -> None:
    for data in (DEFAULT.read_bytes(), word_like_form(), authored_form(), with_people()):
        stored = jd_form.normalize(data, NOW)
        jd_form.assert_normalized(stored)
        jd_form.assert_normalized(render_docx(stored, dict(SAMPLE_CONTEXT)))


@pytest.mark.parametrize(
    "xml",
    [
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>',
        '<w:p><w:r><x:instrText xmlns:x="urn:synt">PAGE</x:instrText></w:r></w:p>',
        "<w:p><w:r><w:delInstrText>PAGE</w:delInstrText></w:r></w:p>",
        "<w:p><w:r><w:fldData>AA==</w:fldData></w:r></w:p>",
        "<w:p><w:r><w:ffData/></w:r></w:p>",
        '<w:p><w:fldSimple w:instr="INCLUDETEXT x"/></w:p>',
        '<w:p><w:fldSimple w:instr=" PAGE "/></w:p>',  # только точное значение
        '<w:p><w:fldSimple w:instr="PAGE \\* MERGEFORMAT"/></w:p>',
        '<w:p><w:fldSimple w:instr="PAGE" w:dirty="true"/></w:p>',
        '<w:p><w:fldSimple instr="PAGE"/></w:p>',
        '<w:p><x:fldSimple xmlns:x="urn:synt" x:instr="PAGE"/></w:p>',
        '<w:p xmlns:x="urn:synt"><w:fldSimple w:instr="PAGE" x:instr="INCLUDETEXT x"/></w:p>',
    ],
)
def test_postcondition_rejects_field_markup(xml: str) -> None:
    stored = accept(make_docx("{{ position }}"))
    assert assert_rejected(with_body(xml, stored)) == BAD + jd_form.FIELD_MARKUP


@pytest.mark.parametrize("attr", sorted(jd_form.PERSON_ATTRS))
def test_postcondition_rejects_person_attributes(attr: str) -> None:
    stored = accept(make_docx("{{ position }}"))
    for xml in (f'<w:p w:{attr}="a"/>', f'<w:p xmlns:x="urn:synt" x:{attr}="a"/>'):
        assert assert_rejected(with_body(xml, stored)) == BAD + jd_form.PERSON_DATA, xml


def test_postcondition_accepts_our_page_fields() -> None:
    stored = accept(make_docx("{{ position }}"))
    for instr in sorted(jd_form.PAGE_FIELDS):
        xml = f'<w:p><w:fldSimple w:instr="{instr}"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>'
        jd_form.assert_normalized(with_body(xml, stored))


def test_postcondition_rejects_dropped_and_orphan_parts() -> None:
    stored = accept(make_docx("{{ position }}"))
    for name in (
        "docProps/custom.xml",
        "customXml/item1.xml",
        "word/people.xml",
        "word/comments.xml",
        "word/commentsExtended.xml",
        "word/synt.xml",  # недостижимая часть
    ):
        assert assert_rejected(rebuild(stored, {name: b"<synt/>"})) == f"{BAD}{PART}", name
    thumb = rebuild(stored, {"docProps/thumbnail.jpeg": b"\xff\xd8\xff" + b"\0" * 8})
    assert assert_rejected(thumb) == f"{BAD}{PART}"
    for kind, target in (("people", "people.xml"), ("comments", "comments.xml")):
        rel = f'<Relationship Id="rIdX" Type="{RELS}/{kind}" Target="{target}"/>'
        linked = rebuild(with_rel(rel, stored), {f"word/{target}": b"<synt/>"})
        assert assert_rejected(linked) == f"{BAD}{REL_TYPE}, {PART}", kind


def test_postcondition_checks_properties() -> None:
    stored = accept(make_docx("{{ position }}"))
    core = members(stored)["docProps/core.xml"]
    app = members(stored)["docProps/app.xml"]
    for name, body in (
        (
            "docProps/core.xml",
            core.replace(
                b"</cp:coreProperties>", b"<dc:creator>a</dc:creator></cp:coreProperties>"
            ),
        ),
        ("docProps/core.xml", core.replace(STAMP.encode(), "Синт".encode(), 1)),
        ("docProps/core.xml", core.replace(b"dcterms:created", b"dcterms:issued")),
        ("docProps/app.xml", app.replace(b"</Properties>", b"<Company>a</Company></Properties>")),
        ("docProps/app.xml", app.replace(jd_form.APPLICATION.encode(), "Синт".encode())),
    ):
        detail = assert_rejected(rebuild(stored, {name: body}))
        assert detail == BAD + jd_form.PROPERTIES, body
    moved = rebuild(
        package_rels(stored, b'Target="docProps/core.xml"', b'Target="docProps/core2.xml"'),
        {"docProps/core2.xml": core},
    )
    assert jd_form.PROPERTIES in assert_rejected(moved)


# --- повреждённые части архива ---


def lzma_corrupt(data: bytes, member: str) -> bytes:
    """Тот же архив, где member сжат LZMA и повреждён: поток не распаковывается."""
    raw = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(raw, "w") as dst:
        for info in src.infolist():
            method = zipfile.ZIP_LZMA if info.filename == member else zipfile.ZIP_DEFLATED
            dst.writestr(info.filename, src.read(info), method)
    blob = bytearray(raw.getvalue())
    start = blob.find(member.encode()) + len(member) + 20
    for k in range(start, start + 40):
        blob[k] ^= 0x5A
    return bytes(blob)


@pytest.mark.parametrize("member", ["word/styles.xml", "_rels/.rels"])
def test_corrupt_compressed_member_is_422(member: str) -> None:
    """Повреждённый поток LZMA (как и deflate, bzip2, неизвестный метод) — 422, не 500."""
    data = lzma_corrupt(make_docx("{{ position }}"), member)
    for check in (lambda: jd_form.normalize(data, NOW), lambda: jd_form.assert_normalized(data)):
        with pytest.raises(AppError) as exc:
            check()
        assert (exc.value.status, exc.value.detail) == (422, jd_form.DAMAGED)


# --- гиперссылки (R45): LibreOffice собирает из w:hyperlink поле HYPERLINK без экранирования ---

SMB = "smb://synt-server/share/"
WEB = "https://example.invalid/ok"
WEB_REL = (
    f'<Relationship Id="rIdWeb" Type="{RELS}/hyperlink" Target="{WEB}" TargetMode="External"/>'
)


def hyperlink(attrs: str, text: str = "Синт-ссылка") -> str:
    return f"<w:p><w:hyperlink {attrs}><w:r><w:t>{text}</w:t></w:r></w:hyperlink></w:p>"


def links(data: bytes, part: str = "word/document.xml") -> list[dict[str, str]]:
    """Атрибуты элементов hyperlink части (любое пространство имён) по локальным именам."""
    root = ElementTree.fromstring(members(data)[part])
    return [
        {k.rsplit("}", 1)[-1]: v for k, v in el.attrib.items()}
        for el in root.iter()
        if el.tag.rsplit("}", 1)[-1] == "hyperlink"
    ]


@pytest.mark.parametrize(
    "attrs",
    [
        f'w:anchor="x&quot; &quot;{SMB}h1"',  # кавычка закрывает адрес — дальше свой
        f'w:anchor="x\\&quot; {SMB}h5"',
        'w:anchor="Синт закладка"',
        'w:anchor="{{ position }}"',
        f'w:anchor="{"a" * 41}"',
        f'xmlns:x="urn:synt" x:anchor="x&quot; &quot;{SMB}h1"',
    ],
)
def test_unsafe_anchor_is_dropped_and_link_unwrapped(attrs: str) -> None:
    """anchor — только имя закладки (\\w, до 40 символов), иначе удаляется; ссылка без r:id и
    anchor заменяется своим содержимым — текст остаётся."""
    out = accept(with_body(hyperlink(attrs)))
    assert links(out) == []
    assert text_of(out).startswith("Синт-ссылка")
    assert everywhere(out, "smb:") == []


def test_link_frame_tooltip_location_history_are_dropped() -> None:
    """tgtFrame, tooltip, docLocation, history удаляются (любое пространство имён, в любой части,
    и у элемента hyperlink не из WordprocessingML); r:id и закладка остаются."""
    attrs = (
        f'r:id="rIdWeb" w:tgtFrame="_blank&quot; &quot;{SMB}h2" '
        f'w:tooltip="x&quot; &quot;{SMB}h3" w:docLocation="x&quot; &quot;{SMB}h4" '
        'w:history="1" w:anchor="_Toc123"'
    )
    other = f'xmlns:x="urn:synt" r:id="rIdWeb" x:tgtFrame="_blank&quot; &quot;{SMB}h2"'
    foreign = f'<x:hyperlink xmlns:x="urn:synt" x:tooltip="{SMB}h3" x:anchor="_Ref1"/>'
    doc = Document()
    doc.add_paragraph("{{ position }}")
    header = doc.sections[0].header.paragraphs[0]
    header._p.append(
        parse_xml(
            f'<w:hyperlink {nsdecls("w")} w:anchor="_Toc1" w:tgtFrame="{SMB}h2">'
            "<w:r><w:t>Синт-колонтитул</w:t></w:r></w:hyperlink>"
        )
    )
    buf = io.BytesIO()
    doc.save(buf)
    body = hyperlink(attrs) + hyperlink(other) + f"<w:p>{foreign}</w:p>"
    out = accept(with_rel(WEB_REL, with_body(body, buf.getvalue())))
    assert links(out) == [
        {"id": "rIdWeb", "anchor": "_Toc123"},
        {"id": "rIdWeb"},
        {"anchor": "_Ref1"},
    ]
    header_part = next(n for n in members(out) if n.startswith("word/header"))
    assert links(out, header_part) == [{"anchor": "_Toc1"}]
    assert everywhere(out, "smb:") == []


def test_plain_anchor_and_web_link_are_kept() -> None:
    """Обычные ссылки — на закладку (_Toc…, кириллица, 40 символов) и на https — не меняются:
    document.xml хранится байт в байт."""
    body = (
        hyperlink('w:anchor="_Toc123"')
        + hyperlink('r:id="rIdWeb"')
        + hyperlink('w:anchor="Раздел_1"')
        + hyperlink(f'w:anchor="{"a" * 40}"')
    )
    data = with_rel(WEB_REL, with_body(body))
    out = accept(data)
    assert links(out) == [
        {"anchor": "_Toc123"},
        {"id": "rIdWeb"},
        {"anchor": "Раздел_1"},
        {"anchor": "a" * 40},
    ]
    assert members(out)["word/document.xml"] == members(data)["word/document.xml"]
    jd_form.assert_normalized(render_docx(out, dict(SAMPLE_CONTEXT)))


@pytest.mark.parametrize(
    "attrs",
    [
        'w:tgtFrame="_blank"',
        'w:tooltip="Синт"',
        'w:docLocation="x"',
        'w:history="1"',
        'w:anchor="x y"',
        'xmlns:x="urn:synt" x:anchor="a&quot;b"',
        'xmlns:x="urn:synt" x:tooltip="Синт"',
    ],
)
def test_postcondition_rejects_link_attributes(attrs: str) -> None:
    stored = accept(with_rel(WEB_REL))
    jd_form.assert_normalized(with_body(hyperlink('r:id="rIdWeb" w:anchor="_Toc1"'), stored))
    detail = assert_rejected(with_body(hyperlink(f'r:id="rIdWeb" {attrs}'), stored))
    assert detail == BAD + jd_form.LINK_ATTRS


@pytest.mark.parametrize(
    "target",
    [
        f"https://example.invalid/&quot; &quot;{SMB}h6",
        f"mailto:synt-001@example.invalid&quot; &quot;{SMB}h7",
        f"https://example.invalid/ {SMB}h8",
        f"https://example.invalid/&quot;{SMB}h9",
        "&quot;https://example.invalid/&quot;",
        " https://example.invalid/",
        "https://example.invalid/a\\b",
        "https://example.invalid/&lt;synt&gt;",
        "https://example.invalid/&#9;synt",
        "https://example.invalid/&#10;synt",
        "https://example.invalid/&#127;synt",
        "https://example.invalid/ synt",
    ],
)
def test_external_link_target_is_strict(target: str) -> None:
    """Адрес внешней гиперссылки — без кавычек, обратной косой черты, угловых скобок, пробелов
    и управляющих символов (проверяется исходный Target): отказ при загрузке и в постусловии."""
    rel = (
        f'<Relationship Id="rIdWeb" Type="{RELS}/hyperlink" Target="{target}" '
        'TargetMode="External"/>'
    )
    body = hyperlink('r:id="rIdWeb"')
    assert reject(with_rel(rel, with_body(body))) == f"{BAD}{BAD_LINK}"
    stored = accept(with_body(body))
    assert assert_rejected(with_rel(rel, stored)) == f"{BAD}{BAD_LINK}"


def test_web_link_targets_accepted() -> None:
    for target in (
        "https://example.invalid/a%20b?x=1&amp;y=%22#z",
        "HTTP://example.invalid/",
        "mailto:synt-001@example.invalid?subject=%D0%A1%D0%B8%D0%BD%D1%82",
    ):
        rel = (
            f'<Relationship Id="rIdWeb" Type="{RELS}/hyperlink" Target="{target}" '
            'TargetMode="External"/>'
        )
        accept(with_rel(rel, with_body(hyperlink('r:id="rIdWeb"'))))


def test_internal_target_without_quotes_and_spaces() -> None:
    """Адрес внутренней связи LibreOffice тоже подставляет в поле HYPERLINK (w:hyperlink с r:id
    на неё): кавычка, пробел, угловые скобки и управляющие символы — отказ, даже если путь
    приводится к части пакета."""
    for target in (
        "media/x&quot; &quot;//synt-server/share/../../../../media/synt.png",
        "media/synt 1.png",
        "media/&lt;synt&gt;.png",
        "media/synt&#9;.png",
        " media/synt.png",
    ):
        rel = f'<Relationship Id="rId909" Type="{RELS}/image" Target="{target}"/>'
        assert reject(with_rel(rel)) == f"{BAD}{OUTSIDE}", target
    rel = f'<Relationship Id="rId909" Type="{RELS}/image" Target="media/synt%201.png"/>'
    accept(with_rel(rel))


# --- изображения (R45): метаданные PNG / JPEG и описания рисунков удаляются ---

PNG_AFTER_IHDR = 33  # сигнатура (8) + IHDR (4 + 4 + 13 + 4)
JPEG = b"\xff\xd8\xff"


def png_chunk(kind: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(kind + data).to_bytes(4, "big")
    return len(data).to_bytes(4, "big") + kind + data + crc


def png_chunks(body: bytes) -> list[bytes]:
    out, pos = [], 8
    while pos < len(body):
        length = int.from_bytes(body[pos : pos + 4], "big")
        out.append(body[pos + 4 : pos + 8])
        pos += 12 + length
    return out


def jpeg_image() -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (4, 4), (0, 120, 200)).save(buf, "JPEG")
    return buf.getvalue()


def jpeg_segment(marker: int, data: bytes) -> bytes:
    return bytes([0xFF, marker]) + (len(data) + 2).to_bytes(2, "big") + data


def png_with_metadata() -> bytes:
    """PNG с автором в tEXt, iTXt, zTXt, eXIf, неизвестном чанке и после IEND; gAMA — остаётся."""
    name = AUTHOR.encode()
    body = png_image()
    meta = (
        png_chunk(b"tEXt", b"Artist\0" + name)
        + png_chunk(b"iTXt", b"Author\0\0\0\0\0" + name)
        + png_chunk(b"zTXt", b"Comment\0\0" + zlib.compress(name))
        + png_chunk(b"eXIf", b"MM\0*" + name)
        + png_chunk(b"tIME", b"\x07\xea\x0b\x02\x09\x1e\x00")
        + png_chunk(b"synT", name)
        + png_chunk(b"gAMA", (45455).to_bytes(4, "big"))
    )
    return body[:PNG_AFTER_IHDR] + meta + body[PNG_AFTER_IHDR:] + name


def jpeg_with_metadata() -> bytes:
    """JPEG с автором в APP1 (EXIF, XMP), APP13, APP15, COM (перед ним — заполняющий байт);
    APP2 (ICC) и APP14 (Adobe) — остаются."""
    name = AUTHOR.encode()
    body = jpeg_image()
    meta = (
        jpeg_segment(0xE1, b"Exif\0\0MM\0*" + name)
        + jpeg_segment(0xE1, b"http://ns.adobe.com/xap/1.0/\0" + name)
        + jpeg_segment(0xE2, b"ICC_PROFILE\0\x01\x01synt-icc")
        + jpeg_segment(0xED, b"Photoshop 3.0\0" + name)
        + jpeg_segment(0xEE, b"Adobe\0d\0\0\0\0\x01")
        + jpeg_segment(0xEF, name)
        + b"\xff"
        + jpeg_segment(0xFE, name)
    )
    return body[:2] + meta + body[2:]


def picture_form(image: bytes, ext: str) -> tuple[bytes, str]:
    """Форма с рисунком python-docx (связь, тип содержимого, wp:docPr), байты рисунка — image."""
    doc = Document()
    doc.add_paragraph("{{ position }}")
    doc.add_picture(io.BytesIO(png_image() if ext == "png" else jpeg_image()))
    buf = io.BytesIO()
    doc.save(buf)
    data = buf.getvalue()
    name = next(n for n in members(data) if n.startswith("word/media/"))
    assert name.endswith(f".{ext}")
    return rebuild(data, {name: image}), name


def test_png_metadata_chunks_are_removed() -> None:
    data, name = picture_form(png_with_metadata(), "png")
    assert everywhere(data, AUTHOR) == [name]
    stored = accept(data)
    assert everywhere(stored, AUTHOR) == []
    out = members(stored)[name]
    assert out.startswith(PNG)
    assert png_chunks(out) == [b"IHDR", b"gAMA", b"IDAT", b"IEND"]
    with Image.open(io.BytesIO(out)) as img:
        img.load()
        assert img.size == (4, 4)
    rendered = render_docx(stored, dict(SAMPLE_CONTEXT))
    jd_form.assert_normalized(rendered)
    assert members(rendered)[name] == out


def test_jpeg_metadata_segments_are_removed() -> None:
    data, name = picture_form(jpeg_with_metadata(), "jpg")
    assert everywhere(data, AUTHOR) == [name]
    stored = accept(data)
    assert everywhere(stored, AUTHOR) == []
    out = members(stored)[name]
    assert out.startswith(JPEG)
    for kept in (b"ICC_PROFILE\0", b"Adobe\0", b"JFIF\0"):  # APP2, APP14, APP0
        assert kept in out
    for gone in (b"Exif\0", b"http://ns.adobe.com/xap", b"Photoshop"):
        assert gone not in out
    clean = jpeg_image()
    assert out[out.index(b"\xff\xda") :] == clean[clean.index(b"\xff\xda") :]  # от SOS — как есть
    with Image.open(io.BytesIO(out)) as img:
        img.load()
        assert img.size == (4, 4)
    rendered = render_docx(stored, dict(SAMPLE_CONTEXT))
    jd_form.assert_normalized(rendered)
    assert members(rendered)[name] == out


def test_clean_images_are_kept_byte_for_byte() -> None:
    for ext, image in (("png", png_image()), ("jpg", jpeg_image())):
        data, name = picture_form(image, ext)
        assert members(accept(data))[name] == image


def test_malformed_png_and_jpeg_are_422() -> None:
    """Обрезанный чанк или сегмент, неверная длина, нет IEND или SOS — 422, как при неверной
    сигнатуре; недостижимое повреждённое изображение просто удаляется."""
    png, jpeg = png_image(), jpeg_image()
    sos = jpeg.index(b"\xff\xda")
    for ext, body in (
        ("png", png[:-6]),  # обрезан IEND
        ("png", png[:-12]),  # нет IEND
        ("png", png[:8] + b"\xff\xff\xff\xff" + png[12:]),  # длина больше файла
        ("png", png[:8]),
        ("jpg", jpeg[:sos]),  # нет SOS
        ("jpg", jpeg[:sos] + b"\xff\xd9"),  # EOI до SOS
        ("jpg", jpeg[:2] + b"\xff\xe1\x00\x40Exif"),  # обрезанный сегмент
        ("jpg", jpeg[:2] + b"\xff\xe1\x00\x01" + jpeg[2:]),  # длина меньше 2
        ("jpg", jpeg[:2] + b"\xff\x00" + jpeg[2:]),  # не маркер
    ):
        data, _ = picture_form(body, ext)
        assert reject(data) == f"{BAD}{PART}", body[:16]
    orphan = rebuild(make_docx("{{ position }}"), {"word/media/orphan.png": png[:-6]})
    assert "word/media/orphan.png" not in members(accept(orphan))


def test_drawing_descriptions_are_removed() -> None:
    """descr, title, alt у docPr, cNvPr, imagedata, shape (любое пространство имён) — старый
    Word пишет туда путь к файлу с папкой пользователя."""
    path = "C:\\Users\\synt-user\\Documents\\Синт-рисунок.png"
    data, _ = picture_form(png_image(), "png")
    doc = members(data)["word/document.xml"]
    doc = doc.replace(b"<wp:docPr ", f'<wp:docPr descr="{path}" title="{AUTHOR}" '.encode())
    doc = doc.replace(b"<pic:cNvPr ", f'<pic:cNvPr descr="{path}" '.encode())
    vml = (
        '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" '
        f'xmlns:o="urn:schemas-microsoft-com:office:office" alt="{AUTHOR}" o:title="{AUTHOR}" '
        f'style="width:10pt;height:10pt"><v:imagedata o:title="{path}"/></v:shape>'
        "</w:pict></w:r></w:p>"
    )
    head, sep, tail = doc.partition(b"<w:body>")
    data = rebuild(data, {"word/document.xml": head + sep + vml.encode() + tail})
    assert everywhere(data, "synt-user") == ["word/document.xml"]
    stored = accept(data)
    assert everywhere(stored, "synt-user") == [] and everywhere(stored, AUTHOR) == []
    out = members(stored)["word/document.xml"]
    assert b"<wp:docPr " in out and b"<pic:cNvPr " in out and b"<v:imagedata" in out


def test_postcondition_rejects_image_metadata() -> None:
    data, name = picture_form(png_image(), "png")
    stored = accept(data)
    for body in (png_with_metadata(), png_image() + b"synt"):
        assert assert_rejected(rebuild(stored, {name: body})) == BAD + jd_form.IMAGE_METADATA
    assert assert_rejected(rebuild(stored, {name: png_image()[:-6]})) == f"{BAD}{PART}"
    jpeg_data, jpeg_name = picture_form(jpeg_image(), "jpg")
    jpeg_stored = accept(jpeg_data)
    detail = assert_rejected(rebuild(jpeg_stored, {jpeg_name: jpeg_with_metadata()}))
    assert detail == BAD + jd_form.IMAGE_METADATA
    doc = members(stored)["word/document.xml"]
    for tag, attr in ((b"<wp:docPr ", b'descr="x" '), (b"<pic:cNvPr ", b'title="x" ')):
        described = rebuild(stored, {"word/document.xml": doc.replace(tag, tag + attr)})
        assert assert_rejected(described) == BAD + jd_form.IMAGE_METADATA
    vml = '<w:p><v:shape xmlns:v="urn:schemas-microsoft-com:vml" alt="x"/></w:p>'
    assert assert_rejected(with_body(vml, stored)) == BAD + jd_form.IMAGE_METADATA


# --- повторное ревью (R45): N1, N3 ---


def test_internal_relationship_without_target_is_422() -> None:
    """N1: внутренняя связь без Target — 422 «связь за пределы документа», не 500."""
    rel = f'<Relationship Id="rIdNoTarget" Type="{RELS}/styles"/>'
    assert reject(with_rel(rel)) == f"{BAD}{OUTSIDE}"
    data = make_docx("{{ position }}")
    package = members(data)["_rels/.rels"].replace(
        b"</Relationships>", rel.encode() + b"</Relationships>"
    )
    assert reject(rebuild(data, {"_rels/.rels": package})) == f"{BAD}{OUTSIDE}"
    web = f'<Relationship Id="rIdNoTarget" Type="{RELS}/hyperlink" TargetMode="External"/>'
    assert reject(with_rel(web)) == f"{BAD}{BAD_LINK}"


SEP = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
PAGE_CODE = "<w:r><w:instrText>PAGE</w:instrText></w:r>"
ONE = "<w:r><w:t>1</w:t></w:r>"


class _CountingElement(etree.ElementBase):
    """Элемент lxml, считающий переходы к следующему соседу (обход между маркерами поля)."""

    steps = 0

    def getnext(self) -> Any:
        _CountingElement.steps += 1
        return super().getnext()


def _counting_editable(body: bytes) -> Any:
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    parser.set_element_class_lookup(etree.ElementDefaultClassLookup(element=_CountingElement))
    return etree.fromstring(body, parser)


@pytest.mark.parametrize(
    ("shape", "fields"),
    [
        # begin / separate n полей в одном абзаце, end — в следующем (quad.py ревью): абзац
        # проверяется до обхода — шагов нет
        (lambda n: f"<w:p>{(BEGIN + SEP + ONE) * n}</w:p><w:p>{END * n}</w:p>", []),
        # то же в одном абзаце, код PAGE: номер страницы — только самое внутреннее поле
        (lambda n: f"<w:p>{(BEGIN + PAGE_CODE + SEP + ONE) * n}{END * n}</w:p>", ["PAGE"]),
    ],
)
def test_page_field_scan_is_linear(
    monkeypatch: pytest.MonkeyPatch, shape: Any, fields: list[str]
) -> None:
    """N3: обход между маркерами поля — после проверки абзаца и до первой разметки поля: число
    шагов линейно по числу полей (без замера времени; прежде — квадратично); поля — текст их
    результата."""
    monkeypatch.setattr(jd_form, "_editable", _counting_editable)
    n = 400
    _CountingElement.steps = 0
    out = jd_form.normalize(with_body(shape(n)), NOW)
    assert _CountingElement.steps <= 8 * n
    assert (_CountingElement.steps > 0) == bool(fields)  # подсчёт работает
    assert fields_left(out) == fields
    assert text_of(out).startswith("1" * n)


def test_part_rooted_in_link_or_field_is_not_500() -> None:
    """Часть, корень которой — hyperlink или fldSimple (колонтитул по связи header): корень не
    разворачивается — 422 по постусловию или форма без удаляемых атрибутов, не 500."""
    rel = f'<Relationship Id="rIdH" Type="{RELS}/header" Target="synt.xml"/>'
    w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

    def form(root: str) -> bytes:
        return rebuild(with_rel(rel), {"word/synt.xml": root.encode()})

    link = f'<w:hyperlink {w} w:tooltip="{SMB}h3"><w:r><w:t>a</w:t></w:r></w:hyperlink>'
    assert links(accept(form(link)), "word/synt.xml") == [{}]
    field_root = f'<w:fldSimple {w} w:instr="INCLUDETEXT x"><w:r><w:t>a</w:t></w:r></w:fldSimple>'
    assert reject(form(field_root)) == BAD + jd_form.FIELD_MARKUP


# --- повторное ревью R47 (R48) ---


def _peak(call: Any) -> int:
    """Пиковая память (tracemalloc) на время call."""
    tracemalloc.start()
    try:
        call()
        return tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()


def test_image_walk_memory_is_proportional_to_size() -> None:
    """Чистка и проверка изображения из множества пустых чанков / сегментов: память — порядка
    размера изображения, а не числа сегментов (прежде — объект на сегмент, R47); чистое
    изображение не копируется, постусловие не собирает вывод."""
    n = 100_000
    jpeg, png = jpeg_image(), png_image()
    app0, com = b"\xff\xe0\x00\x02", b"\xff\xfe\x00\x02"
    idat = png_chunk(b"IDAT", b"")
    kept_jpeg = jpeg[:2] + app0 * n + jpeg[2:]
    mixed_jpeg = jpeg[:2] + (app0 + com) * n + jpeg[2:]
    kept_png = png[:PNG_AFTER_IHDR] + idat * n + png[PNG_AFTER_IHDR:]
    mixed_png = png[:PNG_AFTER_IHDR] + (idat + png_chunk(b"tEXt", b"")) * n + png[PNG_AFTER_IHDR:]
    for name, body in (("x.jpg", kept_jpeg), ("x.png", kept_png)):
        assert jd_form._image_clean(name, body) is body  # чистое — без копии
        assert _peak(partial(jd_form._image_clean, name, body)) < len(body) // 4
        assert _peak(partial(jd_form._image_dirty, name, body)) < len(body) // 4
    for name, body, clean in (
        ("x.jpg", mixed_jpeg, kept_jpeg),
        ("x.png", mixed_png, kept_png),
    ):
        assert jd_form._image_clean(name, body) == clean
        assert jd_form._image_dirty(name, body) is True
        assert _peak(partial(jd_form._image_clean, name, body)) < 3 * len(body)
        assert _peak(partial(jd_form._image_dirty, name, body)) < len(body) // 4
    assert jd_form._image_dirty("x.png", png[:-6]) is None
    assert jd_form._image_dirty("x.gif", b"GIF89a") is False


class _VisitCountingElement(etree.ElementBase):
    """Элемент lxml, считающий просмотренных детей: обход (for, islice, list) и len (в lxml —
    тоже обход всех детей)."""

    visits = 0

    def __iter__(self) -> Iterator[Any]:
        for child in super().__iter__():
            _VisitCountingElement.visits += 1
            yield child

    def __len__(self) -> int:
        size = super().__len__()
        _VisitCountingElement.visits += size
        return size


def _visit_counting_editable(body: bytes) -> Any:
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    parser.set_element_class_lookup(etree.ElementDefaultClassLookup(element=_VisitCountingElement))
    return etree.fromstring(body, parser)


def test_marker_run_props_scanned_once(monkeypatch: pytest.MonkeyPatch) -> None:
    """R47: свойства прогона (w:rPr) маркера поля просматриваются не больше раза на прогон —
    прогон с несколькими маркерами не маркерный, его rPr не читается (прежде — на каждый
    маркер, квадратично). Шаги — число просмотренных элементов rPr, без замера времени."""
    scanned = 0
    real = jd_form._plain_props

    def counting(rpr: Any) -> bool:
        nonlocal scanned
        scanned += len(rpr)
        return real(rpr)

    monkeypatch.setattr(jd_form, "_plain_props", counting)
    monkeypatch.setattr(jd_form, "_editable", _visit_counting_editable)
    markers = "".join(f'<w:fldChar w:fldCharType="{t}"/>' for t in ("begin", "separate", "end"))

    def one_run(m: int, k: int) -> int:  # quad_rpr.py ревью: rPr из m элементов и k полей
        nonlocal scanned
        scanned = _VisitCountingElement.visits = 0
        body = f"<w:p><w:r><w:rPr>{'<w:b/>' * m}</w:rPr>{markers * k}</w:r></w:p>"
        out = jd_form.normalize(with_body(body), NOW)
        assert scanned <= m
        assert fields_left(out) == []
        return _VisitCountingElement.visits

    # просмотр детей (обход и len) — линейно: вдвое больше элементов — прирост не больше
    # 20 просмотров на элемент (прежде — len прогона на каждый маркер)
    small, large = one_run(300, 100), one_run(600, 200)
    assert large - small <= 20 * (300 + 3 * 100)
    m, k = 300, 100
    props = "<w:rPr>" + "<w:b/>" * m + "</w:rPr>"

    def run(xml: str) -> str:
        return f"<w:r>{props}{xml}</w:r>"

    page = (
        run('<w:fldChar w:fldCharType="begin"/>')
        + run("<w:instrText>PAGE</w:instrText>")
        + run('<w:fldChar w:fldCharType="separate"/>')
        + ONE
        + run('<w:fldChar w:fldCharType="end"/>')
    )
    scanned = 0
    out = jd_form.normalize(with_body(f"<w:p>{page * k}</w:p>"), NOW)
    assert scanned <= 4 * m * k  # каждый из четырёх прогонов поля — не больше раза
    assert fields_left(out) == ["PAGE"] * k


def test_link_relationship_must_be_external_hyperlink_of_own_part() -> None:
    """R47: r:id гиперссылки (атрибут id в любом пространстве имён) — только внешняя гиперссылка
    своей части; иначе (связь стилей — ссылка «word/styles.xml» в PDF, неизвестный id, связь
    другой части) ссылка заменяется своим текстом. Постусловие это проверяет."""
    styles = members(make_docx())["word/_rels/document.xml.rels"].decode()
    styles_id = styles.split('Target="styles.xml"')[0].rsplit('Id="', 1)[1].split('"')[0]
    sr = 'xmlns:sr="http://purl.oclc.org/ooxml/officeDocument/relationships"'
    doc = Document()
    doc.add_paragraph("{{ position }}")
    header = doc.sections[0].header.paragraphs[0]
    header._p.append(
        parse_xml(
            f'<w:hyperlink {nsdecls("w", "r")} r:id="rIdHead">'
            "<w:r><w:t>Синт-колонтитул</w:t></w:r></w:hyperlink>"
        )
    )
    buf = io.BytesIO()
    doc.save(buf)
    head_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + WEB_REL.replace("rIdWeb", "rIdHead")
        + "</Relationships>"
    )
    body = (
        hyperlink(f'r:id="{styles_id}"', "Синт-стили")
        + hyperlink('r:id="rIdNone" w:anchor="_Toc1"', "Синт-нет")
        + hyperlink('r:id="rIdHead"', "Синт-чужая")  # связь колонтитула, не документа
        + hyperlink('xmlns:x="urn:synt" r:id="rIdWeb" x:id="rIdNone"', "Синт-второй-id")
        + hyperlink(f'{sr} sr:id="rIdWeb" w:anchor="_Toc2"', "Синт-strict")
        + hyperlink('r:id="rIdWeb"', "Синт-сайт")
    )
    data = with_rel(WEB_REL, with_body(body, buf.getvalue()))
    header_part = next(n for n in members(data) if n.startswith("word/header"))
    rels_part = f"word/_rels/{header_part.rsplit('/', 1)[1]}.rels"
    out = accept(rebuild(data, {rels_part: head_rels.encode()}))
    assert links(out) == [{"id": "rIdWeb", "anchor": "_Toc2"}, {"id": "rIdWeb"}]
    for text in ("Синт-стили", "Синт-нет", "Синт-чужая", "Синт-второй-id", "Синт-сайт"):
        assert text in text_of(out)
    assert links(out, header_part) == [{"id": "rIdHead"}]
    jd_form.assert_normalized(render_docx(out, dict(SAMPLE_CONTEXT)))
    for rid in (styles_id, "rIdNone", "rIdHead"):
        detail = assert_rejected(with_body(hyperlink(f'r:id="{rid}"'), out))
        assert detail == BAD + jd_form.LINK_ATTRS, rid
    other_ns = hyperlink('xmlns:x="urn:synt" r:id="rIdWeb" x:id="rIdNone"')
    assert assert_rejected(with_body(other_ns, out)) == BAD + jd_form.LINK_ATTRS


def test_duplicate_relationship_id_is_rejected() -> None:
    """R49: Id связи в .rels — единственный (OPC; сравнение с учётом регистра, как записано):
    по повтору LibreOffice мог бы взять для гиперссылки другую связь. Отказ при загрузке и в
    постусловии; Id, различающиеся регистром, — разные."""
    web = WEB_REL.replace("rIdWeb", "rIdDup")
    other = f'<Relationship Id="rIdDup" Type="{RELS}/styles" Target="styles.xml"/>'
    body = hyperlink('r:id="rIdDup"')
    for rels in (web + other, other + web, web + web):
        assert reject(with_rel(rels, with_body(body))) == BAD + jd_form.DUPLICATE_ID, rels
    stored = accept(with_rel(web, with_body(body)))
    assert assert_rejected(with_rel(other, stored)) == BAD + jd_form.DUPLICATE_ID
    accept(with_rel(web + WEB_REL.replace("rIdWeb", "RIDDUP"), with_body(body)))


A_NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"'


def test_drawing_links_follow_link_relationship_rule() -> None:
    """R49, R50: hlinkClick, hlinkHover, hlinkMouseOver (любое пространство имён) — без action,
    tgtFrame, tooltip, history, invalidUrl; остаются только со связью id на внешнюю гиперссылку
    своей части, иначе (пустая связь, без id) удаляются — у рисунка связь стилей давала в PDF
    ссылку «word/styles.xml»."""
    data, _ = picture_form(png_image(), "png")
    rels = members(data)["word/_rels/document.xml.rels"].decode()
    styles_id = rels.split('Target="styles.xml"')[0].rsplit('Id="', 1)[1].split('"')[0]
    links_xml = (
        f'<a:hlinkClick {A_NS} r:id="{styles_id}"/>',
        f'<a:hlinkHover {A_NS} r:id="rIdNone"/>',
        f'<a:hlinkClick {A_NS} r:id="" action="ppaction://hlinkshowjump?jump=firstslide"/>',
        f'<a:hlinkClick {A_NS} action="ppaction://hlinkfile"/>',
        f'<x:hlinkMouseOver xmlns:x="urn:synt" x:id="{styles_id}"/>',
        f'<a:hlinkClick {A_NS} xmlns:x="urn:synt" r:id="rIdWeb" x:id="rIdNone"/>',
        f'<a:hlinkHover {A_NS} r:id=""/>',  # пустая связь без action — ничего не делает
        f'<a:hlinkClick {A_NS} r:id="rIdWeb"/>',  # остаётся
        (  # остаётся без атрибутов кроме связи
            f'<a:hlinkHover {A_NS} r:id="rIdWeb" action="ppaction://hlinkfile" '
            f'tgtFrame="_blank&quot; &quot;{SMB}d" tooltip="Синт" history="1" invalidUrl="x"/>'
        ),
    )
    doc = members(data)["word/document.xml"]
    doc = doc.replace(
        b'name="Picture 1"/>', ('name="Picture 1">' + "".join(links_xml) + "</wp:docPr>").encode()
    )
    assert b"hlinkClick" in doc
    form = with_rel(WEB_REL, rebuild(data, {"word/document.xml": doc}))
    out = accept(form)
    kept = [
        dict(el.attrib)
        for el in ElementTree.fromstring(members(out)["word/document.xml"]).iter()
        if el.tag.rsplit("}", 1)[-1] in ("hlinkClick", "hlinkHover", "hlinkMouseOver")
    ]
    assert kept == [{f"{{{REL_NS}}}id": "rIdWeb"}, {f"{{{REL_NS}}}id": "rIdWeb"}]
    jd_form.assert_normalized(render_docx(out, dict(SAMPLE_CONTEXT)))
    stored_doc = members(out)["word/document.xml"]
    extra = [
        f'<a:hlinkClick {A_NS} r:id="rIdWeb" {attr}="x"/>'
        for attr in ("action", "tgtFrame", "tooltip", "history", "invalidUrl")
    ]
    for bad in [*links_xml[:7], *extra]:
        linked = stored_doc.replace(b"</wp:docPr>", bad.encode() + b"</wp:docPr>", 1)
        detail = assert_rejected(rebuild(out, {"word/document.xml": linked}))
        assert detail == BAD + jd_form.LINK_ATTRS, bad


def test_jd_form_only_own_application() -> None:
    """Новая форма пишет «Расчёт численности»; любой другой Application отклоняется (формы
    с прежним значением приводит к нему миграция 0037)."""
    stored = accept(make_docx("{{ position }}"))
    app = members(stored)["docProps/app.xml"]
    assert jd_form.APPLICATION == "Расчёт численности"
    assert children(stored, "docProps/app.xml") == [("Application", "Расчёт численности")]
    assert not hasattr(jd_form, "LEGACY_APPLICATIONS")
    other = rebuild(
        stored, {"docProps/app.xml": app.replace(jd_form.APPLICATION.encode(), b"Synt")}
    )
    assert assert_rejected(other) == BAD + jd_form.PROPERTIES
