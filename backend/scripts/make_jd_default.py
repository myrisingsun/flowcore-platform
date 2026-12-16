"""Собирает типовую форму должностной инструкции backend/templates/jd_default.docx.

Форма — DOCX с метками jinja (docxtpl); набор меток — app.services.jd_render.MARKS. Шрифт —
Open Sans. Результат детерминирован (фиксированные даты), файл коммитится вместе со скриптом.

Запуск из каталога backend:  python -m scripts.make_jd_default
"""

import io
from datetime import datetime
from pathlib import Path

from docx import Document
from docx.document import Document as DocumentType
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml.xmlchemy import BaseOxmlElement
from docx.shared import Cm, Pt
from docx.text.paragraph import Paragraph

from app.services.documents import stable_zip

OUT = Path(__file__).resolve().parents[1] / "templates" / "jd_default.docx"
FONT = "Open Sans"
STAMP = datetime(2026, 11, 2)  # дата сборки формы: метки времени файла не зависят от запуска

# (заголовок раздела, метка списка, шаблон пункта; tag — служебные абзацы цикла docxtpl)
SECTIONS = (
    ("1. Общие положения", "general", "1.{{ loop.index }}. {{ item }}"),
    ("2. Функции", "functions", "2.{{ loop.index }}. {{ item }}"),
    ("3. Требования к квалификации", "requirements", "3.{{ loop.index }}. {{ item }}"),
    (
        "4. Участие в процессах",
        "processes",
        "{{ item.number }} {{ item.name }}{% if item.roles %} — {{ item.roles }}{% endif %}",
    ),
    ("5. Права", "rights", "5.{{ loop.index }}. {{ item }}"),
    ("6. Ответственность", "responsibility", "6.{{ loop.index }}. {{ item }}"),
)


def _fonts(rfonts: BaseOxmlElement) -> None:
    """Шрифт всех групп символов; тематические атрибуты убираются — иначе они главнее имени."""
    for attr in ("asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"):
        rfonts.attrib.pop(qn(f"w:{attr}"), None)
    for attr in ("ascii", "hAnsi", "eastAsia", "cs"):
        rfonts.set(qn(f"w:{attr}"), FONT)


def _style_document(doc: DocumentType) -> None:
    section = doc.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)  # A4
    section.left_margin, section.right_margin = Cm(3), Cm(1.5)
    section.top_margin = section.bottom_margin = Cm(2)

    defaults = doc.styles.element.find(qn("w:docDefaults"))
    if defaults is not None:
        for rfonts in defaults.iter(qn("w:rFonts")):
            _fonts(rfonts)
    normal = doc.styles["Normal"]
    normal.font.name = FONT
    _fonts(normal.element.rPr.rFonts)
    normal.font.size = Pt(10)
    normal.paragraph_format.space_after = Pt(4)
    normal.paragraph_format.line_spacing = 1.15

    props = doc.core_properties
    props.title, props.subject = "Должностная инструкция", "Типовая форма"
    props.author, props.last_modified_by, props.comments = "", "", ""
    props.created = props.modified = STAMP


def _para(
    doc: DocumentType,
    text: str,
    *,
    bold: bool = False,
    size: int | None = None,
    align: WD_ALIGN_PARAGRAPH | None = None,
    before: int | None = None,
    keep_next: bool = False,
) -> Paragraph:
    p = doc.add_paragraph()
    run = p.add_run(text)  # одним фрагментом: метки jinja не должны разрываться
    run.bold = bold or None
    if size:
        run.font.size = Pt(size)
    if align is not None:
        p.alignment = align
    if before is not None:
        p.paragraph_format.space_before = Pt(before)
    p.paragraph_format.keep_with_next = keep_next or None
    return p


def build() -> bytes:
    doc = Document()
    _style_document(doc)
    center = WD_ALIGN_PARAGRAPH.CENTER

    _para(doc, "ДОЛЖНОСТНАЯ ИНСТРУКЦИЯ", bold=True, size=14, align=center)
    _para(doc, "{{ position }}", bold=True, size=12, align=center)
    _para(doc, "{{ legal_entity }}", align=center)
    _para(doc, "{%p if subdivision %}")
    _para(doc, "{{ subdivision }}", align=center)
    _para(doc, "{%p endif %}")

    for title, mark, item in SECTIONS:
        _para(doc, title, bold=True, size=11, before=12, keep_next=True)
        _para(doc, f"{{%p for item in {mark} %}}")
        _para(doc, item)
        _para(doc, "{%p endfor %}")

    _para(doc, "Дата составления: {{ date }}", before=18)
    _para(doc, "Ознакомлен: ______________________ (подпись)", before=12)
    _para(doc, "Дата ознакомления: ______________")

    buf = io.BytesIO()
    doc.save(buf)
    return stable_zip(buf.getvalue(), STAMP)


def main() -> None:
    OUT.write_bytes(build())
    print(f"{OUT.name}: {OUT.stat().st_size} байт")


if __name__ == "__main__":
    main()
