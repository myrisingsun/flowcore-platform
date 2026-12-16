"""Проверка файла схемы процесса (спринт 53): тип по содержимому, разметка BPMN, защита от
XXE и «billion laughs». Данные синтетические; имя файла в текст ошибки не попадает."""

import pytest

from app.core.errors import AppError
from app.services.process_diagrams import detect_kind

BPMN_NS = (
    'xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" '
    'xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" '
    'xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"'
)


def bpmn(
    name: str = "Синт-задача", *, shape: bool = True, diagram: bool = True, decl: str = ""
) -> str:
    di = ""
    if diagram:
        body = (
            '<bpmndi:BPMNShape id="S1" bpmnElement="T1">'
            '<dc:Bounds x="1" y="1" width="10" height="10"/></bpmndi:BPMNShape>'
            if shape
            else ""
        )
        di = (
            '<bpmndi:BPMNDiagram id="D1"><bpmndi:BPMNPlane id="P1" bpmnElement="Pr1">'
            f"{body}</bpmndi:BPMNPlane></bpmndi:BPMNDiagram>"
        )
    return (
        f'{decl}<bpmn:definitions {BPMN_NS} id="Defs">'
        f'<bpmn:process id="Pr1"><bpmn:task id="T1" name="{name}"/></bpmn:process>{di}'
        "</bpmn:definitions>"
    )


BPMN_OK = bpmn().encode()
PDF = b"%PDF-1.7\n%synt\n"
BAD_TYPE = "Допускаются файлы BPMN (.bpmn) и PDF; содержимое должно соответствовать расширению"
BROKEN = "Файл повреждён или слишком велик"
NO_DI = "В файле нет разметки схемы — выгрузите BPMN вместе с диаграммой или приложите PDF"


def fail(name: str, data: bytes, text: str) -> str:
    with pytest.raises(AppError) as e:
        detect_kind(name, data)
    assert e.value.status == 422
    assert e.value.detail == text
    assert name not in e.value.detail
    return str(e.value.detail)


def test_ok_kinds() -> None:
    assert detect_kind("Синт.bpmn", BPMN_OK) == "bpmn"
    assert detect_kind("s.PDF", PDF) == "pdf"


def test_bpmn_windows_1251() -> None:
    data = bpmn(decl='<?xml version="1.0" encoding="windows-1251"?>').encode("windows-1251")
    assert detect_kind("s.bpmn", data) == "bpmn"


def test_no_markup() -> None:
    fail("s.bpmn", bpmn(diagram=False).encode(), NO_DI)
    fail("s.bpmn", bpmn(shape=False).encode(), NO_DI)


def test_shape_outside_diagram() -> None:
    shape = (
        '<bpmndi:BPMNShape id="S1" bpmnElement="T1"><dc:Bounds x="1" y="1" width="1" height="1"/>'
        "</bpmndi:BPMNShape>"
    )
    data = (
        bpmn(diagram=False).replace("</bpmn:definitions>", '<bpmndi:BPMNDiagram id="D"/>' + shape)
        + "</bpmn:definitions>"
    )
    fail("s.bpmn", data.encode(), NO_DI)


def test_wrong_type() -> None:
    fail("s.bpmn", PDF, BAD_TYPE)
    fail("s.pdf", BPMN_OK, BAD_TYPE)
    fail("s.xml", BPMN_OK, BAD_TYPE)
    fail("s.xml", PDF, BAD_TYPE)
    fail("s.bpmn", b'<root xmlns="urn:x"><a/></root>', BAD_TYPE)
    fail("s.bpmn", b"<definitions><a/></definitions>", BAD_TYPE)


def test_xxe_and_bomb() -> None:
    xxe = b'<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x SYSTEM "file:///etc/passwd">]><d>&x;</d>'
    fail("s.bpmn", xxe, BROKEN)
    bomb = (
        b'<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaaaaaaaa">'
        b'<!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">'
        b'<!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]><l>&c;</l>'
    )
    fail("s.bpmn", bomb, BROKEN)


def test_too_many_elements() -> None:
    root = (
        bpmn()
        .encode()
        .replace(b"</bpmn:definitions>", b"<bpmn:x/>" * 200_001 + b"</bpmn:definitions>")
    )
    fail("s.bpmn", root, BROKEN)


def test_broken_xml() -> None:
    fail("s.bpmn", b"<bpmn:definitions", BROKEN)
    fail("s.bpmn", b"\xff\xfe<<<", BROKEN)
