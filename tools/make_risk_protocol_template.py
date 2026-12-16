"""Шаблон черновика протокола комитета по рискам (FR-E-07) для docxtpl:
backend/templates/risk_protocol.docx.

Шаблон хранится в репозитории; скрипт — чтобы его можно было пересобрать после правки
разметки. Запуск из каталога backend: `python ../tools/make_risk_protocol_template.py`.
Переменные контекста — app.services.risk_package.protocol_context."""

from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.shared import Pt

OUT = Path(__file__).resolve().parents[1] / "backend" / "templates" / "risk_protocol.docx"


def _table(doc, header: list[str], loop: str, cells: list[str]) -> None:  # type: ignore[no-untyped-def]
    """Таблица со строкой шапки и строкой-циклом docxtpl ({%tr for %} … {%tr endfor %})."""
    t = doc.add_table(rows=4, cols=len(header))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, h in enumerate(header):
        cell = t.rows[0].cells[i]
        cell.text = h
        for run in cell.paragraphs[0].runs:
            run.bold = True
    t.rows[1].cells[0].text = "{%tr for " + loop + " %}"
    for i, value in enumerate(cells):
        t.rows[2].cells[i].text = value
    t.rows[3].cells[0].text = "{%tr endfor %}"


def main() -> None:
    doc = Document()
    style = doc.styles["Normal"]
    style.font.name = "Arial"
    style.font.size = Pt(10)

    doc.add_heading("Протокол заседания комитета по рискам {{ protocol_ref }}", level=1)
    doc.add_paragraph("Черновик. Сформирован: {{ generated }}").runs[0].italic = True
    rows = (
        ("Дата заседания", "{{ meeting_date }}"),
        ("Участники", "{{ participants }}"),
        ("Снимок матрицы", "{{ snapshot_date }} (методология v{{ version }})"),
        ("Предыдущий снимок", "{{ previous_date }}"),
        ("Рисков в снимке", "{{ total }}"),
        ("По зонам", "{{ zones }}"),
    )
    t = doc.add_table(rows=len(rows), cols=2)
    t.style = "Table Grid"
    for i, (label, value) in enumerate(rows):
        t.rows[i].cells[0].text = label
        t.rows[i].cells[1].text = value

    doc.add_heading("1. Риски со сменой зоны", level=2)
    doc.add_paragraph("{{ changes_note }}")
    _table(
        doc,
        ["ID", "Риск", "Было", "Стало", "Изменение"],
        "c in changes",
        ["{{ c.code }}", "{{ c.name }}", "{{ c.before }}", "{{ c.after }}", "{{ c.change }}"],
    )
    doc.add_paragraph("Оценены впервые (в предыдущем снимке без оценки): {{ first_note }}")
    _table(
        doc,
        ["ID", "Риск", "Оценка"],
        "f in first_assessed",
        ["{{ f.code }}", "{{ f.name }}", "{{ f.after }}"],
    )
    doc.add_paragraph("Новые риски: {{ new_risks }}")
    doc.add_paragraph("Исключённые риски: {{ closed_risks }}")

    doc.add_heading("2. Записи реестра комитета", level=2)
    _table(
        doc,
        ["Запись", "Риск", "Событие", "Юрлицо", "Приоритет", "Статус", "План / меры", "Срок",
         "Результат за месяц", "Эскалация"],
        "r in records",
        ["{{ r.code }}", "{{ r.risk }}", "{{ r.event }}", "{{ r.entity }}", "{{ r.priority }}",
         "{{ r.status }}", "{{ r.plan }}", "{{ r.due }}", "{{ r.result }}", "{{ r.escalation }}"],
    )  # fmt: skip

    doc.add_heading("3. Решения", level=2)
    _table(
        doc,
        ["ID", "Риск", "Решение"],
        "d in decisions",
        ["{{ d.code }}", "{{ d.name }}", "{{ d.decision }}"],
    )
    doc.add_paragraph("Решили: ____________________________________________")

    doc.core_properties.author = ""
    doc.core_properties.title = "Протокол комитета по рискам"
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc.save(OUT)
    print(f"Шаблон записан: {OUT}")


if __name__ == "__main__":
    main()
