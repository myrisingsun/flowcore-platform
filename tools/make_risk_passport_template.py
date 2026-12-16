"""Шаблон паспорта риска (FR-E-08) для docxtpl: backend/templates/risk_passport.docx.

Шаблон хранится в репозитории; скрипт — чтобы его можно было пересобрать после правки
разметки. Запуск из каталога backend: `python ../tools/make_risk_passport_template.py`.
Переменные контекста — app.services.risk_export.passport_context."""

from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.shared import Pt

OUT = Path(__file__).resolve().parents[1] / "backend" / "templates" / "risk_passport.docx"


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

    doc.add_heading("Паспорт риска {{ code }}", level=1)
    doc.add_paragraph("{{ name }}").runs[0].bold = True
    doc.add_paragraph("Сформирован: {{ generated }}. {{ deleted }}")

    doc.add_heading("Описание", level=2)
    rows = (
        ("Источник риска", "{{ source }}"),
        ("Категория", "{{ category }}"),
        ("Статус", "{{ status }}"),
        ("Владелец риска", "{{ owner }}"),
        ("Внутренний контроль", "{{ control }}"),
        ("Внешний надзор / контрагент", "{{ oversight }}"),
        ("Сценарий / описание", "{{ scenario }}"),
        ("Нормативная база", "{{ legal_basis }}"),
        ("Типы последствий", "{{ consequences }}"),
        ("Связи (чек-лист, процессы, ВНД)", "{{ links }}"),
        ("Должность владельца", "{{ owner_position }}"),
        ("Назначение на должность", "{{ owner_assigned }}"),
        ("Должности контроля", "{{ control_positions }}"),
        ("Процессы УК", "{{ processes }}"),
        ("ВНД", "{{ vnd }}"),
        ("Юрлица (применимость)", "{{ legal_entities }}"),
    )
    t = doc.add_table(rows=len(rows), cols=2)
    t.style = "Table Grid"
    for i, (label, value) in enumerate(rows):
        t.rows[i].cells[0].text = label
        t.rows[i].cells[1].text = value

    doc.add_heading("Оценка", level=2)
    doc.add_paragraph(
        "Текущая оценка: {{ current }} (от {{ assessed }}, методология v{{ version }})"
    )
    doc.add_paragraph("Целевая оценка: {{ target }}")

    doc.add_heading("История оценок", level=2)
    _table(
        doc,
        ["Дата", "Код", "Балл", "Зона", "Методология", "Канал", "Обоснование"],
        "h in history",
        ["{{ h.date }}", "{{ h.code }}", "{{ h.score }}", "{{ h.zone }}", "{{ h.version }}",
         "{{ h.channel }}", "{{ h.justification }}"],
    )  # fmt: skip

    doc.add_heading("Мероприятия", level=2)
    _table(
        doc,
        ["Код", "Мероприятие", "Тип", "Статус", "Ответственный"],
        "a in actions",
        ["{{ a.code }}", "{{ a.name }}", "{{ a.type }}", "{{ a.status }}", "{{ a.responsible }}"],
    )

    doc.add_heading("Индикаторы раннего предупреждения (KRI)", level=2)
    doc.add_paragraph("{%p for k in kri %}")
    doc.add_paragraph("{{ k }}", style="List Bullet")
    doc.add_paragraph("{%p endfor %}")

    doc.core_properties.author = ""
    doc.core_properties.title = "Паспорт риска"
    OUT.parent.mkdir(parents=True, exist_ok=True)
    doc.save(OUT)
    print(f"Шаблон записан: {OUT}")


if __name__ == "__main__":
    main()
