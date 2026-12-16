"""Загружаемая форма ДИ (спринт 29, ADR-18, R42, R45, R48): лимиты архива, нормализация,
постусловие.

Форму загружает администратор, а LibreOffice в worker и docxtpl в api и worker её разбирают.
Вместо проверки полей и свойств по спискам форма перестраивается в канонический вид (удалить
лишнее — всегда безопасная сторона), а затем на результате проверяется простое постусловие:
- check_archive — по оглавлению zip, до чтения и разбора частей: распакованный архив не
  больше 20 МБ, каждая XML-часть (*.xml, *.rels) не больше 2 МБ;
- normalize — части архива по allowlist имён (иначе 422 с причиной); в форму попадают только
  части, достижимые по связям от _rels/.rels; custom.xml, эскиз, people, примечания, customXml
  удаляются; core.xml и app.xml — новые (только даты загрузки и Application); исправления
  (tracked changes) и метки шаблона в кодах полей — 422; поля Word — без кода: результат поля
  остаётся текстом, только номер страницы (PAGE / NUMPAGES / SECTIONPAGES) снова становится
  полем — нашим `<w:fldSimple w:instr="…">`; у гиперссылок удаляются tgtFrame, tooltip,
  docLocation, history и anchor не по имени закладки, ссылка со связью не на внешнюю
  гиперссылку своей части или без связи и закладки — текст; у ссылки рисунка (hlinkClick,
  hlinkHover, hlinkMouseOver) удаляются action, tgtFrame, tooltip, history, invalidUrl, а без
  связи на внешнюю гиперссылку своей части — она сама; у PNG и JPEG удаляются метаданные, у
  рисунков — описания (descr, title, alt); атрибуты с именами людей удаляются;
- assert_normalized — постусловие на сохраняемой форме и на каждой подставленной ДИ
  (jd_render.check_template, jd_build.render_document): части и связи по allowlist, Id связей
  в части не повторяются (внешние — только гиперссылки на http, https, mailto без кавычек,
  обратной косой черты, угловых скобок, пробелов и управляющих символов, во внутренних адресах
  их тоже нет; изображения — по сигнатуре), нет разметки полей, кроме нашего номера страницы,
  нет атрибутов авторов и удаляемых атрибутов гиперссылок, связей гиперссылок и ссылок рисунков
  не на внешнюю гиперссылку своей части, метаданных PNG / JPEG и описаний рисунков, удаляемых
  и недостижимых частей, свойства — только даты и Application. LibreOffice видит только поля,
  выпущенные нами, и гиперссылки на проверенный внешний адрес или имя закладки. Метаданные
  GIF, BMP, EMF, WMF и сегменты JPEG после SOS остаются (ADR-18).
Каждая XML-часть разбирается defusedxml (без DTD и сущностей). Ошибки — 422 с короткой причиной
словами, без значений из файла."""

import io
import itertools
import lzma
import posixpath
import re
import zipfile
import zlib
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any
from urllib.parse import unquote

from defusedxml import ElementTree
from lxml import etree

from app.core.errors import AppError
from app.services.risk_evidence import DAMAGED

MB = 1024 * 1024
MAX_UNPACKED_BYTES = 20 * MB
MAX_XML_PART_BYTES = 2 * MB
UNPACKED_TOO_BIG = "Форма слишком велика: в распакованном виде больше 20 МБ"
XML_PART_TOO_BIG = "Форма слишком велика: часть документа (XML) больше 2 МБ"
ACTIVE_CONTENT = "Форма содержит недопустимые элементы: "
MAIN_DOCUMENT = "word/document.xml"
JINJA_IN_CODE = "метки шаблона в коде поля или адресе связи"
BAD_LINK = "гиперссылка не на http, https или mailto"
EXTERNAL_REL = "внешняя связь"
EXTERNAL_REF = "внешняя ссылка в разметке"
REL_NOT_ALLOWED = "связь недопустимого типа"
DUPLICATE_ID = "повторяющийся идентификатор связи"
TARGET_OUTSIDE = "связь за пределы документа"
ALT_CHUNK = "внедрённый документ (altChunk)"
EMBEDDINGS = "внедрённые объекты (OLE, пакеты, ActiveX)"
DATA_BINDING = "привязка данных (dataBinding)"
PART_NOT_ALLOWED = "посторонние части архива"
MAIN_PART = "основной документ не word/document.xml"
# постусловие: после normalize не встречаются — только в документе, собранном подстановкой
# (|safe) или в обход загрузки
FIELD_MARKUP = "поле Word (кроме номера страницы)"
PERSON_DATA = "сведения об авторах правок"
PROPERTIES = "свойства документа"
LINK_ATTRS = "атрибуты гиперссылки"
IMAGE_METADATA = "метаданные или описания изображений"
# отдельные сообщения (не список недопустимых элементов) — приоритетнее общего
REVISIONS_COMMENTS = (
    "Примите или отклоните исправления и удалите примечания, затем загрузите форму снова"
)
SVG_NOT_SUPPORTED = "SVG-изображения не поддерживаются — замените на PNG"
FONT_EMBED = "Отключите внедрение шрифтов в Word (Параметры → Сохранение)"
STANDALONE = (REVISIONS_COMMENTS, SVG_NOT_SUPPORTED, FONT_EMBED)
REASONS = (
    FIELD_MARKUP,
    PERSON_DATA,
    PROPERTIES,
    LINK_ATTRS,
    IMAGE_METADATA,
    JINJA_IN_CODE,
    BAD_LINK,
    EXTERNAL_REL,
    EXTERNAL_REF,
    REL_NOT_ALLOWED,
    DUPLICATE_ID,
    TARGET_OUTSIDE,
    ALT_CHUNK,
    EMBEDDINGS,
    DATA_BINDING,
    PART_NOT_ALLOWED,
    MAIN_PART,
)
_JINJA = ("{{", "{%", "{#")
_WEB = ("http:", "https:", "mailto:")
# адрес связи LibreOffice подставляет в поле HYPERLINK "…" без экранирования (R45): в Target —
# без кавычек, обратной косой черты, угловых скобок, пробелов и управляющих символов (Word
# пишет пробел как %20)
_UNSAFE_TARGET = re.compile(r'["\\<>\s\x00-\x1f\x7f]')
# части архива вне word/ и customXml/ (имена исходного архива; custom.xml, эскиз и customXml
# normalize удаляет, assert_normalized их не допускает)
_FIXED_PARTS = frozenset(
    {
        "[content_types].xml",
        "_rels/.rels",
        "docprops/core.xml",
        "docprops/app.xml",
        "docprops/custom.xml",
        "docmetadata/labelinfo.xml",  # метка чувствительности Microsoft 365
    }
)
_THUMBNAIL = re.compile(r"docprops/thumbnail\.(?:jpe?g|png|emf|wmf)")
# изображения word/media/: сигнатура сверяется с расширением (SVG исключён — внешние href)
_MEDIA_MAGIC: dict[str, tuple[bytes, ...]] = {
    "png": (b"\x89PNG\r\n\x1a\n",),
    "jpg": (b"\xff\xd8\xff",),
    "jpeg": (b"\xff\xd8\xff",),
    "gif": (b"GIF87a", b"GIF89a"),
    "bmp": (b"BM",),
    "emf": (b"\x01\x00\x00\x00",),  # EMR_HEADER (iType=1)
    "wmf": (b"\xd7\xcd\xc6\x9a", b"\x01\x00\x09\x00", b"\x02\x00\x09\x00"),  # placeable / standard
}
_MEDIA_EXT = frozenset(_MEDIA_MAGIC)
_FONT_EXT = frozenset({"odttf", "fntdata"})  # внедрённые шрифты
_XML_START = (b"<", b"\xef\xbb\xbf", b"\xff\xfe", b"\xfe\xff")  # '<' или BOM — разметка, не образ
_IMAGE_CT = "image/"
# типы содержимого WordprocessingML / XML: часть с таким типом должна быть в XML-allowlist
_XML_CONTENT = ("wordprocessingml", "+xml", "/xml")
# типы внутренних связей нормализованной формы (последний сегмент Type, без учёта регистра);
# связи удаляемых частей (custom-properties, thumbnail, people, comments*, customXml*,
# attachedTemplate) normalize снимает — здесь их нет
_INTERNAL_RELS = frozenset(
    {
        "officedocument",
        "core-properties",
        "extended-properties",
        "styles",
        "styleswitheffects",
        "settings",
        "websettings",
        "fonttable",
        "theme",
        "numbering",
        "header",
        "footer",
        "footnotes",
        "endnotes",
        "image",
        "glossarydocument",
        "classificationlabels",  # метка чувствительности Microsoft 365
    }
)
_EMBEDDED_RELS = frozenset({"oleobject", "package", "control", "activexcontrolbinary"})
_W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_ZIP_ERRORS = (
    zipfile.BadZipFile,
    zipfile.LargeZipFile,
    NotImplementedError,  # неизвестный метод сжатия
    RuntimeError,  # зашифрованная часть
    OSError,  # в том числе повреждённый поток bzip2
    EOFError,
    zlib.error,
    lzma.LZMAError,  # повреждённый поток LZMA
)


def _is_xml(name: str) -> bool:
    low = name.lower()
    return low.endswith(".xml") or low.endswith(".rels")


def check_archive(data: bytes) -> None:
    """Лимиты по оглавлению zip (части не читаются). Не zip — проверку типа делает
    risk_evidence.check_file."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
    except (*_ZIP_ERRORS, ValueError):
        return
    if any(i.file_size > MAX_XML_PART_BYTES for i in infos if _is_xml(i.filename)):
        raise AppError(422, XML_PART_TOO_BIG)
    if sum(i.file_size for i in infos) > MAX_UNPACKED_BYTES:
        raise AppError(422, UNPACKED_TOO_BIG)


def _local(name: Any) -> str:
    return name.rsplit("}", 1)[-1] if isinstance(name, str) else ""


def _parse(body: bytes) -> Any:
    try:
        return ElementTree.fromstring(body)
    except Exception:  # повреждённый или опасный XML (defusedxml): DTD-сущности и т. п.
        raise AppError(422, DAMAGED) from None


def _editable(body: bytes) -> Any:
    """Дерево lxml для правки части (префиксы пространств имён сохраняются). Сначала — та же
    проверка defusedxml: объявления сущностей и внешние ссылки не принимаются."""
    _parse(body)
    parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    try:
        return etree.fromstring(body, parser)
    except etree.XMLSyntaxError:
        raise AppError(422, DAMAGED) from None


def _serialize(root: Any) -> bytes:
    return bytes(etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True))


def _entry_kind(name: str) -> str | None:
    """Допустимая часть архива: 'xml' — разбирается и проверяется, 'media' — изображение
    (сигнатура сверяется с расширением отдельно); None — посторонняя часть."""
    low = name.casefold()  # имена частей OPC сравниваются без учёта регистра
    if "\\" in low or low.startswith("/") or posixpath.normpath(low) != low:
        return None
    if low in _FIXED_PARTS:
        return "xml"
    if _THUMBNAIL.fullmatch(low):
        return "media"
    top, _, rest = low.partition("/")
    if top not in ("word", "customxml") or not rest:
        return None
    if rest.endswith(".xml"):
        return "xml"
    if rest.endswith(".rels") and posixpath.basename(posixpath.dirname(low)) == "_rels":
        return "xml"
    ext = rest.rsplit(".", 1)[-1]
    if top == "word" and rest.startswith("media/") and ext in _MEDIA_EXT:
        return "media"
    return None


def _foreign_part(name: str) -> str:
    """Причина для части вне allowlist: внедрённые объекты, SVG, шрифты или прочее."""
    low = name.casefold()
    ext = low.rsplit(".", 1)[-1] if "." in low else ""
    if "/embeddings/" in f"/{low}":
        return EMBEDDINGS
    if ext == "svg":
        return SVG_NOT_SUPPORTED
    if ext in _FONT_EXT or "/fonts/" in f"/{low}":
        return FONT_EMBED
    return PART_NOT_ALLOWED


def _media_ok(name: str, body: bytes) -> bool:
    """Содержимое изображения word/media/* совпадает с расширением по сигнатуре и не является
    разметкой (начало '<' или BOM)."""
    head = body[:8]
    if head.startswith(_XML_START):
        return False
    ext = name.rsplit(".", 1)[-1].casefold()
    magic = _MEDIA_MAGIC.get(ext)
    return magic is not None and head.startswith(magic)


# метаданные изображений (R45): в PNG остаются только чанки изображения, в JPEG до SOS
# удаляются APP1 (EXIF / XMP), APP3–APP13, APP15 и COM; GIF, BMP, EMF, WMF — как есть
_PNG_KEPT = frozenset(
    {
        b"IHDR",
        b"PLTE",
        b"IDAT",
        b"IEND",
        b"tRNS",
        b"gAMA",
        b"cHRM",
        b"sRGB",
        b"iCCP",
        b"sBIT",
        b"pHYs",
        b"bKGD",
    }
)
_JPEG_DROPPED = frozenset({0xE1, *range(0xE3, 0xEE), 0xEF, 0xFE})
_JPEG_BARE = frozenset({0x01, *range(0xD0, 0xD8)})  # маркеры без длины (TEM, RST0–RST7)
_JPEG_SOS = 0xDA


_FILLS = re.compile(rb"\xff+")


class _BrokenImage(Exception):
    """Повреждённая структура PNG / JPEG."""


def _png_drops(body: bytes) -> Iterator[tuple[int, int]]:
    """Удаляемые участки PNG: чанки не из _PNG_KEPT и всё после IEND. Обрезанный чанк, неверная
    длина, нет IEND — _BrokenImage."""
    pos = 8
    while pos + 12 <= len(body):
        length = int.from_bytes(body[pos : pos + 4], "big")
        kind, end = body[pos + 4 : pos + 8], pos + 12 + length
        if length > 0x7FFFFFFF or end > len(body):
            break
        if kind not in _PNG_KEPT:
            yield pos, end
        if kind == b"IEND":
            if end < len(body):
                yield end, len(body)
            return
        pos = end
    raise _BrokenImage


def _jpeg_drops(body: bytes) -> Iterator[tuple[int, int]]:
    """Удаляемые участки JPEG между SOI и SOS: сегменты _JPEG_DROPPED и заполняющие 0xFF; от SOS
    — ничего. Не маркер, обрезанный сегмент, неверная длина, нет SOS — _BrokenImage."""
    pos = 2
    while pos + 1 < len(body):
        marker = body[pos + 1]
        if body[pos] != 0xFF or marker in (0x00, 0xD8, 0xD9):
            break
        if marker == _JPEG_SOS:
            return
        if marker == 0xFF:  # заполняющие байты: последний 0xFF — начало маркера
            fills = _FILLS.match(body, pos)
            last = fills.end() - 1 if fills else pos + 1
            yield pos, last
            pos = last
        elif marker in _JPEG_BARE:
            pos += 2
        else:
            end = pos + 2 + int.from_bytes(body[pos + 2 : pos + 4], "big")
            if end < pos + 4 or end > len(body):
                break
            if marker in _JPEG_DROPPED:
                yield pos, end
            pos = end
    raise _BrokenImage


def _image_drops(name: str, body: bytes) -> Iterator[tuple[int, int]]:
    """Удаляемые участки изображения (по расширению: PNG, JPEG); прочих форматов — нет."""
    ext = name.rsplit(".", 1)[-1].casefold()
    if ext == "png":
        return _png_drops(body)
    if ext in ("jpg", "jpeg"):
        return _jpeg_drops(body)
    return iter(())


def _image_clean(name: str, body: bytes) -> bytes | None:
    """Изображение без удаляемых участков (_image_drops); если удалять нечего — тот же объект;
    повреждённая структура — None. Вывод — один bytearray: память порядка размера изображения,
    а не числа чанков и сегментов (R47)."""
    out, view, start, dropped = bytearray(), memoryview(body), 0, False
    try:
        for lo, hi in _image_drops(name, body):
            out += view[start:lo]
            start, dropped = hi, True
    except _BrokenImage:
        return None
    if not dropped:
        return body
    out += view[start:]
    return bytes(out)


def _image_dirty(name: str, body: bytes) -> bool | None:
    """Есть ли что удалять (постусловие: вывод не собирается); повреждённая структура — None."""
    try:
        return next(_image_drops(name, body), None) is not None
    except _BrokenImage:
        return None


def _ct_is_xml(ct: str) -> bool:
    return any(token in ct for token in _XML_CONTENT) or "relationships" in ct


def _content_types_bad(root: Any) -> bool:
    """[Content_Types].xml: Default и Override не должны подменять роль части — тип изображения
    только для картиночных расширений / частей, тип XML / WordprocessingML только для xml / rels;
    любое иное сопоставление Default — отказ."""
    for el in root.iter():
        tag = _local(el.tag)
        ct = (el.get("ContentType") or "").casefold()
        if tag == "Default":
            ext = (el.get("Extension") or "").casefold()
            if ct.startswith(_IMAGE_CT):
                if ext not in _MEDIA_MAGIC:
                    return True
            elif _ct_is_xml(ct):
                if ext not in ("xml", "rels"):
                    return True
            else:
                return True  # иное сопоставление расширения — не нужно форме
        elif tag == "Override":
            kind = _entry_kind((el.get("PartName") or "").lstrip("/"))
            if ct.startswith(_IMAGE_CT) and kind != "media":
                return True
            if _ct_is_xml(ct) and kind != "xml":
                return True
    return False


def _web_target(target: str) -> bool:
    """Адрес внешней гиперссылки (исходный Target): http, https или mailto, без _UNSAFE_TARGET."""
    return target.lower().startswith(_WEB) and _UNSAFE_TARGET.search(target) is None


def _xml_reasons(root: Any) -> Iterator[str]:
    """Обычная XML-часть: altChunk, привязка данных, ссылки href / src не на фрагмент."""
    for el in root.iter():
        tag = _local(el.tag)
        if tag == "altChunk":
            yield ALT_CHUNK
        elif tag == "dataBinding":  # привязка к внешним данным XML-части — не нужна форме
            yield DATA_BINDING
        for key, value in el.attrib.items():
            if _local(key) in ("href", "src") and value and not value.startswith(("#", "data:")):
                yield EXTERNAL_REF


def _resolve(base: str, target: str) -> str | None:
    """Часть пакета по адресу внутренней связи; абсолютный путь (/word/…) — от корня пакета
    (допустимо по OPC), относительный — от каталога base; схема, обратная косая черта, адрес
    сетевого пути (//сервер/…), выход за корень или _UNSAFE_TARGET в исходном адресе — None."""
    if _UNSAFE_TARGET.search(target):
        return None
    path = unquote(target)
    if not path or "\\" in path or ":" in path or path.startswith("//"):
        return None
    relative = path.lstrip("/") if path.startswith("/") else posixpath.join(base, path)
    joined = posixpath.normpath(relative)
    if joined == ".." or joined.startswith(("../", "/")):
        return None
    return joined.casefold()


def _rels_reasons(root: Any, rels_name: str) -> Iterator[str]:
    """Связи части rels_name: внешние — только гиперссылки на http, https, mailto; внутренние
    — только типов _INTERNAL_RELS и внутри пакета; в связях пакета (_rels/.rels) основной
    документ — word/document.xml, свойства — только docProps/core.xml и docProps/app.xml
    (связи свойств в других .rels — недопустимый тип). attachedTemplate normalize снимает со
    всех .rels, поэтому здесь он — обычный недопустимый тип. Id связи — единственный в части
    (OPC; с учётом регистра, как записан): по повтору LibreOffice мог бы взять для гиперссылки
    другую связь (R49)."""
    package = rels_name.casefold() == "_rels/.rels"
    base = posixpath.dirname(posixpath.dirname(rels_name))  # X/_rels/Y.rels -> X
    main: list[str | None] = []
    ids: set[str] = set()
    for rel in root.iter():
        if _local(rel.tag) != "Relationship":
            continue
        rid = rel.get("Id")
        if rid is not None:
            if rid in ids:
                yield DUPLICATE_ID
            ids.add(rid)
        kind = (rel.get("Type") or "").rstrip("/").rsplit("/", 1)[-1].lower()
        target = rel.get("Target") or ""
        if any(mark in target for mark in _JINJA):
            yield JINJA_IN_CODE
        if (rel.get("TargetMode") or "").lower() == "external":
            if kind != "hyperlink":
                yield EXTERNAL_REL
            elif not _web_target(target):
                yield BAD_LINK
            continue
        if kind == "font":
            yield FONT_EMBED
            continue
        if kind not in _INTERNAL_RELS:
            if kind == "afchunk":
                yield ALT_CHUNK
            else:
                yield EMBEDDINGS if kind in _EMBEDDED_RELS else REL_NOT_ALLOWED
            continue
        resolved = _resolve(base, target)
        if resolved is None:
            yield TARGET_OUTSIDE
        if package and kind == "officedocument":
            main.append(resolved)
        if kind in _PROPERTY_RELS:
            if not package:
                yield REL_NOT_ALLOWED
            elif resolved != _PROPERTY_RELS[kind][0].casefold():
                yield PROPERTIES
    if package and main != [MAIN_DOCUMENT]:
        yield MAIN_PART


# --- нормализация полей (R42): LibreOffice видит только поля, выпущенные нами ---

# разметка полей Word (локальные имена, любое пространство имён): удаляется с содержимым;
# fldSimple заменяется своим содержимым
_FIELD_MARKUP = frozenset({"fldChar", "instrText", "delInstrText", "fldData", "ffData"})
_FIELD_ELEMENTS = _FIELD_MARKUP | {"fldSimple"}
PAGE_FIELDS = frozenset({"PAGE", "NUMPAGES", "SECTIONPAGES"})
_PAGE_CODE = re.compile(
    r"\s*(PAGE|NUMPAGES|SECTIONPAGES)(?:\s*\\\*\s*(?:MERGEFORMAT|Arabic))*\s*", re.IGNORECASE
)
# элементы без текста, которые Word пишет между прогонами кода поля
_CODE_SILENT = frozenset({_W_NS + "bookmarkStart", _W_NS + "bookmarkEnd", _W_NS + "proofErr"})


class _Field:
    """Сложное поле части: индексы begin / separate / end в порядке документа."""

    def __init__(self, begin: int, in_code: bool) -> None:
        self.begin, self.in_code = begin, in_code
        self.sep: int | None = None
        self.end: int | None = None


def _drop(el: Any) -> None:
    parent = el.getparent()
    if parent is not None:
        parent.remove(el)


def _blank(el: Any) -> bool:
    return not (el.text or "").strip()


def _fld_type(el: Any) -> str:
    """Тип fldChar для разметки области поля: {W}fldCharType, иначе такой же локальный
    атрибут в любом пространстве имён (ошибка здесь меняет только то, какой текст останется)."""
    value = el.get(_W_NS + "fldCharType")
    if value is None:
        value = next((v for k, v in el.attrib.items() if _local(k) == "fldCharType"), "")
    return str(value)


def _plain_props(rpr: Any) -> bool:
    """{W}rPr прогона: только пустые элементы WordprocessingML (форматирование), без текста."""
    return _blank(rpr) and all(
        isinstance(c.tag, str)
        and c.tag.startswith(_W_NS)
        and len(c) == 0
        and _blank(c)
        and not (c.tail or "").strip()
        for c in rpr
    )


def _marker_run(fc: Any, kind: str) -> Any | None:
    """Прогон {W}r, в котором только {W}fldChar с единственным атрибутом типа {W}fldCharType =
    kind и не больше одного {W}rPr форматирования; иначе None. Число детей проверяется до rPr
    и без len (в lxml это обход всех детей): rPr прогона читается не больше раза — у каждого
    маркера свой прогон (R47)."""
    run = fc.getparent()
    types = [k for k in fc.attrib if _local(k) == "fldCharType"]
    if fc.tag != _W_NS + "fldChar" or types != [_W_NS + "fldCharType"] or fc.get(types[0]) != kind:
        return None
    if run is None or run.tag != _W_NS + "r" or not _blank(run):
        return None
    kids = list(itertools.islice(run, 3))
    if len(kids) > 2:
        return None
    if any(c is not fc and not (c.tag == _W_NS + "rPr" and _plain_props(c)) for c in kids):
        return None
    return run


def _code_text(run: Any) -> str | None:
    """Код поля в прогоне {W}r: текст {W}instrText; иное с текстом — None (не читается строго)."""
    if run.tag != _W_NS + "r" or not _blank(run):
        return None
    text: list[str] = []
    for c in run:
        if c.tag == _W_NS + "rPr" and _plain_props(c):
            continue
        if c.tag != _W_NS + "instrText" or len(c):
            return None
        text.append(c.text or "")
    return "".join(text)


def _code_between(rb: Any, rs: Any) -> str | None:
    """Код поля между прогонами rb и rs одного абзаца: текст {W}instrText прогонов {W}r, между
    ними — лишь закладки и пометки правописания; иное — None. Обход останавливается на первом
    узле не из кода."""
    code: list[str] = []
    el = rb.getnext()
    while el is not rs:
        if el is None:
            return None
        if not (el.tag in _CODE_SILENT and _blank(el) and len(el) == 0):
            text = _code_text(el)
            if text is None:
                return None
            code.append(text)
        el = el.getnext()
    return "".join(code)


def _result_between(rs: Any, re_: Any) -> list[Any] | None:
    """Результат поля — соседи между прогонами rs и re_ одного абзаца без разметки полей; иначе
    None. Обход останавливается на первой разметке поля (N3): у вложенных полей абзаца он не
    идёт по чужим полям — время по всем полям части линейное."""
    out: list[Any] = []
    el = rs.getnext()
    while el is not re_:
        if el is None or any(_local(d.tag) in _FIELD_ELEMENTS for d in el.iter()):
            return None
        out.append(el)
        el = el.getnext()
    return out


def _page_field(begin: Any, sep: Any, end: Any) -> tuple[Any, Any, Any, str, list[Any]] | None:
    """Номер страницы для повторного выпуска: begin / separate / end — каждый в своём {W}r
    одного {W}p; код — только текст {W}instrText прогонов {W}r этого абзаца (между ними — лишь
    закладки и пометки правописания) и строго PAGE / NUMPAGES / SECTIONPAGES с \\* MERGEFORMAT /
    \\* Arabic; в результате нет разметки полей. Иначе None — поле станет текстом. Ошибка чтения
    может только превратить поле в текст: выпускается фиксированный instr. Абзац всех трёх
    прогонов проверяется до обхода (N3)."""
    rb, rs, re_ = _marker_run(begin, "begin"), _marker_run(sep, "separate"), _marker_run(end, "end")
    if rb is None or rs is None or re_ is None:
        return None
    para = rb.getparent()
    if para is None or para.tag != _W_NS + "p":
        return None
    if rs.getparent() is not para or re_.getparent() is not para:
        return None
    code = _code_between(rb, rs)
    match = None if code is None else _PAGE_CODE.fullmatch(code)
    result = None if match is None else _result_between(rs, re_)
    if match is None or result is None:
        return None
    return rb, rs, re_, match.group(1).upper(), result


def _simple_page(el: Any, marked: set[Any]) -> str | None:
    """Номер страницы из исходного fldSimple: {W}fldSimple в {W}p с единственным атрибутом
    instr — {W}instr, строго PAGE / NUMPAGES / SECTIONPAGES, без разметки полей внутри."""
    parent = el.getparent()
    instr = [k for k in el.attrib if _local(k) == "instr"]
    if el.tag != _W_NS + "fldSimple" or instr != [_W_NS + "instr"] or el in marked:
        return None
    if parent is None or parent.tag != _W_NS + "p":
        return None
    match = _PAGE_CODE.fullmatch(str(el.get(instr[0])))
    return match.group(1).upper() if match else None


def _new_page_field(anchor: Any, instr: str, content: list[Any]) -> Any:
    """Наш `<w:fldSimple w:instr="…">` перед anchor; content переносится внутрь."""
    simple = anchor.makeelement(_W_NS + "fldSimple", {_W_NS + "instr": instr})
    anchor.addprevious(simple)
    for el in content:
        simple.append(el)
    return simple


def _normalize_fields(root: Any) -> bool:
    """Поля части без кода: область кода сложного поля (begin … separate, без separate — до
    end, без end — до конца части) удаляется вместе с маркерами, результат остаётся обычным
    содержимым; fldSimple заменяется содержимым; fldChar, instrText, delInstrText, fldData,
    ffData удаляются везде (любое пространство имён). Номер страницы, прочитанный строго
    (_page_field, _simple_page), — наш fldSimple с результатом внутри. Время линейное: области
    кода объединяются до удаления; номер страницы читается так, что каждый узел просматривается
    не больше раза — обход не идёт дальше своего абзаца и первой разметки поля, rPr прогона
    маркера читается один раз (_marker_run). True — часть изменена."""
    nodes = [el for el in root.iter() if isinstance(el.tag, str)]
    pos = {el: i for i, el in enumerate(nodes)}
    last = list(range(len(nodes)))  # индекс последнего потомка
    for i in range(len(nodes) - 1, -1, -1):
        kids = [c for c in nodes[i] if isinstance(c.tag, str)]
        if kids:
            last[i] = last[pos[kids[-1]]]

    stack: list[_Field] = []
    fields: list[_Field] = []
    open_codes = 0  # полей стека, у которых ещё идёт код
    for i, el in enumerate(nodes):
        if _local(el.tag) != "fldChar":
            continue
        kind = _fld_type(el)
        if kind == "begin":
            stack.append(_Field(i, open_codes > 0))
            open_codes += 1
        elif kind == "separate" and stack and stack[-1].sep is None:
            stack[-1].sep = i
            open_codes -= 1
        elif kind == "end" and stack:
            done = stack.pop()
            done.end = i
            open_codes -= done.sep is None
            fields.append(done)
    fields.extend(stack)

    emits = []
    for f in fields:
        if not f.in_code and f.sep is not None and f.end is not None:
            page = _page_field(nodes[f.begin], nodes[f.sep], nodes[f.end])
            if page is not None:
                emits.append(page)

    spans = sorted(
        (last[f.begin], len(nodes) if f.sep is None and f.end is None else (f.sep or f.end or 0))
        for f in fields
    )
    merged: list[list[int]] = []
    for lo, hi in spans:
        if merged and lo < merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], hi)
        else:
            merged.append([lo, hi])
    doomed: list[Any] = []
    for lo, hi in merged:
        i = lo + 1
        while i < hi:
            if last[i] < hi:  # поддерево целиком в коде поля
                doomed.append(nodes[i])
                i = last[i] + 1
            else:  # предок маркера separate / end — внутрь
                i += 1
    for el in doomed:
        _drop(el)

    ours: set[Any] = set()
    for rb, rs, re_, instr, result in emits:
        ours.add(_new_page_field(rb, instr, result))
        for run in (rb, rs, re_):
            _drop(run)

    simples = [el for el in root.iter() if _local(el.tag) == "fldSimple" and el not in ours]
    marked: set[Any] = set()  # элементы с разметкой полей в поддереве (не считая себя)
    for el in reversed([e for e in root.iter() if isinstance(e.tag, str)]):
        if any(_local(c.tag) in _FIELD_ELEMENTS or c in marked for c in el):
            marked.add(el)
    for el in simples:
        if el.getparent() is None:  # корень части не разворачивается — его проверит постусловие
            continue
        simple_kind = _simple_page(el, marked)
        if simple_kind is not None:
            _new_page_field(el, simple_kind, list(el))
        else:
            for child in list(el):
                el.addprevious(child)
        _drop(el)

    rest = [el for el in root.iter() if _local(el.tag) in _FIELD_MARKUP]
    for el in rest:
        _drop(el)
    return bool(doomed or emits or simples or rest)


# --- гиперссылки (R45): LibreOffice собирает из w:hyperlink поле HYPERLINK "адрес" \t "кадр"
# без экранирования — кавычка в атрибуте дописывает свой адрес, а адрес берёт из связи r:id
# любого типа (связь стилей — ссылка «word/styles.xml», R47)

_LINK_DROPPED = frozenset({"tgtFrame", "tooltip", "docLocation", "history"})
_ANCHOR = re.compile(r"\w{1,40}")  # имя закладки: буквы, цифры, _ (в том числе _Toc…)
_R_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"


def _bad_link_attr(key: str, value: str) -> bool:
    name = _local(key)
    return name in _LINK_DROPPED or (name == "anchor" and _ANCHOR.fullmatch(value) is None)


def _link_ids(rels: Any) -> frozenset[str]:
    """Id внешних связей-гиперссылок части — прямых {PKG}Relationship её .rels (None — нет)."""
    if rels is None:
        return frozenset()
    return frozenset(
        str(rel.get("Id"))
        for rel in rels
        if rel.tag == _PKG_REL
        and rel.get("Id") is not None
        and _external(rel)
        and _rel_kind(rel) == "hyperlink"
    )


def _foreign_link(el: Any, link_ids: frozenset[str]) -> bool:
    """У hyperlink атрибут id (любое пространство имён) — не внешняя гиперссылка своей части."""
    return any(_local(k) == "id" and v not in link_ids for k, v in el.attrib.items())


# ссылки DrawingML (рисунки, фигуры): пустые элементы свойств со связью r:id (R49); их кадр,
# подсказка, действие и прочее удаляются всегда (R50)
_DRAWING_LINKS = frozenset({"hlinkClick", "hlinkHover", "hlinkMouseOver"})
_DRAWING_LINK_DROPPED = _LINK_DROPPED | {"action", "invalidUrl"}


def _bad_drawing_link(el: Any, link_ids: frozenset[str]) -> bool:
    """Ссылка DrawingML без связи на внешнюю гиперссылку своей части: атрибута id (любое
    пространство имён) нет, он пустой или не из link_ids."""
    ids = [v for k, v in el.attrib.items() if _local(k) == "id"]
    return not ids or any(not v or v not in link_ids for v in ids)


def _normalize_links(root: Any, link_ids: frozenset[str]) -> bool:
    """hyperlink (любое пространство имён): без tgtFrame, tooltip, docLocation, history и
    anchor не по _ANCHOR; со связью не на внешнюю гиперссылку своей части (_foreign_link,
    link_ids — _link_ids её .rels) или без r:id и anchor — заменяется своим содержимым; у ссылки
    DrawingML удаляются атрибуты _DRAWING_LINK_DROPPED, а по _bad_drawing_link — она сама.
    True — часть изменена."""
    changed = False
    for el in [e for e in root.iter() if _local(e.tag) in _DRAWING_LINKS]:
        for key in [k for k in el.attrib if _local(k) in _DRAWING_LINK_DROPPED]:
            del el.attrib[key]
            changed = True
        if _bad_drawing_link(el, link_ids):
            _drop(el)
            changed = True
    for el in [e for e in root.iter() if _local(e.tag) == "hyperlink"]:
        for key in [k for k, v in el.attrib.items() if _bad_link_attr(k, v)]:
            del el.attrib[key]
            changed = True
        if el.getparent() is None:  # корень части не разворачивается
            continue
        if _foreign_link(el, link_ids) or (
            el.get(_R_ID) is None and not any(_local(k) == "anchor" for k in el.attrib)
        ):
            for child in list(el):
                el.addprevious(child)
            _drop(el)
            changed = True
    return changed


# --- нормализация пакета (R42): свойства, люди, примечания, части вне связей ---

_PKG_REL = "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship"
PACKAGE_RELS = "_rels/.rels"
CONTENT_TYPES = "[content_types].xml"
APPLICATION = "Расчёт численности"
# свойства документа: тип связи пакета -> (часть, Type связи, ContentType); части заменяются
# новыми — core.xml с датами создания и изменения (время загрузки), app.xml с Application
_PROPERTY_RELS = {
    "core-properties": (
        "docProps/core.xml",
        "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties",
        "application/vnd.openxmlformats-package.core-properties+xml",
    ),
    "extended-properties": (
        "docProps/app.xml",
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties",
        "application/vnd.openxmlformats-officedocument.extended-properties+xml",
    ),
}
_PROPERTY_PARTS = {part.casefold(): part for part, _, _ in _PROPERTY_RELS.values()}
# связи удаляемых частей (последний сегмент Type): пользовательские свойства, эскиз, люди,
# примечания, customXml, путь шаблона — удаляются со всех .rels вместе с частями
_DROPPED_RELS = frozenset(
    {
        "custom-properties",
        "thumbnail",
        "people",
        "comments",
        "commentsextended",
        "commentsids",
        "commentsextensible",
        "customxml",
        "customxmlprops",
        "attachedtemplate",
    }
)
# удаляемые части по имени (без учёта регистра), на какую бы связь они ни попали
_DROPPED_PART = re.compile(
    r"docprops/(?:custom\.xml|thumbnail\..*)|word/people\.xml"
    r"|word/comments(?:extended|ids|extensible)?\.xml|customxml/.*"
)
# исправления (tracked changes) — отклоняются: принять их автоматически значит изменить текст
_TRACKED_CHANGES = frozenset(
    {
        "ins",
        "del",
        "moveFrom",
        "moveTo",
        "rPrChange",
        "pPrChange",
        "sectPrChange",
        "tblPrChange",
        "trPrChange",
        "tcPrChange",
        "numberingChange",
    }
)
# якоря примечаний и области разрешений (w:ed / w:edGrp — редакторы) — удаляются из текста
_ANCHORS = frozenset(
    {"commentRangeStart", "commentRangeEnd", "commentReference", "permStart", "permEnd"}
)
_SETTINGS_DROPPED = frozenset({"attachedTemplate", "docVars", "rsids", "documentProtection"})
# атрибуты с именами и учётными записями людей (любое пространство имён) — удаляются везде
PERSON_ATTRS = frozenset({"author", "initials", "ed", "edGrp", "userId", "providerId"})
# описания рисунков: старый Word пишет туда путь к файлу с папкой пользователя (R45)
_DRAWINGS = frozenset({"docPr", "cNvPr", "imagedata", "shape"})
_DRAWING_TEXT = frozenset({"descr", "title", "alt"})
_CODE_TEXT = frozenset({"instrText", "delInstrText"})


def _core_xml(now: datetime) -> bytes:
    stamp = now.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        "<cp:coreProperties"
        ' xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"'
        ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"'
        ' xmlns:dcmitype="http://purl.org/dc/dcmitype/"'
        ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        f'<dcterms:created xsi:type="dcterms:W3CDTF">{stamp}</dcterms:created>'
        f'<dcterms:modified xsi:type="dcterms:W3CDTF">{stamp}</dcterms:modified>'
        "</cp:coreProperties>"
    ).encode()


_APP_XML = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"'
    ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    f"<Application>{APPLICATION}</Application></Properties>"
).encode()


def _rel_kind(rel: Any) -> str:
    return str(rel.get("Type") or "").rstrip("/").rsplit("/", 1)[-1].lower()


def _external(rel: Any) -> bool:
    return str(rel.get("TargetMode") or "").lower() == "external"


def _rels_of(part: str) -> str:
    folder, name = posixpath.split(part)
    return posixpath.join(folder, "_rels", name + ".rels")


def _owner_dir(rels_name: str) -> str:
    return posixpath.dirname(posixpath.dirname(rels_name))  # X/_rels/Y.rels -> X


def _reachable(trees: dict[str, Any], names: set[str], skip: frozenset[str]) -> set[str]:
    """Части (имена без учёта регистра), достижимые по внутренним связям от _rels/.rels, их .rels
    и [Content_Types].xml. Связь — только прямой потомок {PKG}Relationship; связи типов skip и
    удаляемые части (_DROPPED_PART) не ведут никуда."""
    keep = {CONTENT_TYPES}
    todo = [PACKAGE_RELS]
    while todo:
        rels = todo.pop()
        if rels not in names or rels in keep:
            continue
        keep.add(rels)
        for rel in trees.get(rels, ()):
            if rel.tag != _PKG_REL or _external(rel) or _rel_kind(rel) in skip:
                continue
            target = _resolve(_owner_dir(rels), str(rel.get("Target") or ""))
            if target is None or target not in names or target in keep:
                continue
            if _DROPPED_PART.fullmatch(target):
                continue
            keep.add(target)
            todo.append(_rels_of(target))
    return keep


def _entry_reasons(
    z: zipfile.ZipFile, infos: list[zipfile.ZipInfo], *, normal: bool = False
) -> set[str]:
    """Части архива по allowlist имён (без учёта регистра; дубль — подмена), сигнатуры
    изображений, наличие _rels/.rels. normal (постусловие): изображения word/media/ — без
    метаданных и с целой структурой (эскиз — удаляемая часть, его отмечает проверка частей)."""
    found: set[str] = set()
    names = [i.filename.casefold() for i in infos]
    if PACKAGE_RELS not in names:
        found.add(MAIN_PART)
    if len(set(names)) != len(names):
        found.add(PART_NOT_ALLOWED)
    for info in infos:
        kind = _entry_kind(info.filename)
        if kind is None:
            found.add(_foreign_part(info.filename))
        elif kind == "media":
            body = z.read(info)
            if not _media_ok(info.filename, body):
                found.add(PART_NOT_ALLOWED)
            elif normal and _THUMBNAIL.fullmatch(info.filename.casefold()) is None:
                dirty = _image_dirty(info.filename, body)
                if dirty is not False:
                    found.add(PART_NOT_ALLOWED if dirty is None else IMAGE_METADATA)
    return found


def _raise(found: set[str]) -> None:
    for message in STANDALONE:
        if message in found:
            raise AppError(422, message)
    if found:
        raise AppError(422, ACTIVE_CONTENT + ", ".join(r for r in REASONS if r in found))


def _tracked_changes(root: Any) -> bool:
    """Исправление: тег исправления или любой элемент с атрибутом author (любое пространство
    имён) — надмножество тегов исправлений."""
    return any(
        _local(el.tag) in _TRACKED_CHANGES or any(_local(k) == "author" for k in el.attrib)
        for el in root.iter()
        if isinstance(el.tag, str)
    )


def _jinja_in_codes(root: Any) -> bool:
    """Метки шаблона в кодах полей части (весь текст instrText подряд — метка может быть
    разбита по прогонам) или в instr у fldSimple."""
    code: list[str] = []
    for el in root.iter():
        tag = _local(el.tag)
        if tag in _CODE_TEXT:
            code.append(el.text or "")
        elif tag == "fldSimple":
            code.extend(str(v) for k, v in el.attrib.items() if _local(k) == "instr")
    text = "".join(code)
    return any(mark in text for mark in _JINJA)


def _normalize_content(root: Any, link_ids: frozenset[str]) -> bool:
    """Поля (_normalize_fields), гиперссылки (_normalize_links; link_ids — внешние
    гиперссылки части), якоря примечаний и области разрешений, в настройках — путь шаблона,
    переменные документа, rsid, защита; атрибуты PERSON_ATTRS везде, _DRAWING_TEXT у рисунков
    (_DRAWINGS)."""
    changed = _normalize_fields(root)
    changed = _normalize_links(root, link_ids) or changed
    doomed = [el for el in root.iter() if _local(el.tag) in _ANCHORS]
    if _local(root.tag) == "settings":
        doomed += [el for el in root if _local(el.tag) in _SETTINGS_DROPPED]
    for el in doomed:
        _drop(el)
    for el in root.iter():
        if not isinstance(el.tag, str):
            continue
        drawing = _local(el.tag) in _DRAWINGS
        for key in [
            k
            for k in el.attrib
            if _local(k) in PERSON_ATTRS or (drawing and _local(k) in _DRAWING_TEXT)
        ]:
            del el.attrib[key]
            changed = True
    return changed or bool(doomed)


def _normalize_rels(root: Any, rels_name: str, keep: set[str], names: set[str]) -> bool:
    """Только прямые {PKG}Relationship; без связей удаляемых типов и связей на удалённые части.
    В _rels/.rels связи свойств заменяются связями на новые docProps/core.xml и app.xml."""
    package = rels_name == PACKAGE_RELS
    changed = False
    for rel in list(root):
        drop = rel.tag != _PKG_REL
        if not drop:
            kind = _rel_kind(rel)
            target = (
                None
                if _external(rel)
                else _resolve(_owner_dir(rels_name), str(rel.get("Target") or ""))
            )
            drop = (
                kind in _DROPPED_RELS
                or (package and kind in _PROPERTY_RELS)
                or (target is not None and target in names and target not in keep)
            )
        if drop:
            root.remove(rel)
            changed = True
    if package:
        taken = {rel.get("Id") for rel in root}
        for part, rel_type, _ in _PROPERTY_RELS.values():
            rid = next(f"rIdHc{n}" for n in itertools.count(1) if f"rIdHc{n}" not in taken)
            taken.add(rid)
            etree.SubElement(root, _PKG_REL, Id=rid, Type=rel_type, Target=part)
        changed = True
    return changed


def _normalize_content_types(root: Any, final: set[str]) -> bool:
    """Override только для частей формы; Override свойств — новые, по одному."""
    for el in list(root):
        if _local(el.tag) != "Override":
            continue
        part = str(el.get("PartName") or "").lstrip("/").casefold()
        if part not in final or part in _PROPERTY_PARTS:
            root.remove(el)
    namespace = etree.QName(root).namespace
    tag = f"{{{namespace}}}Override" if namespace else "Override"
    for part, _, content_type in _PROPERTY_RELS.values():
        etree.SubElement(root, tag, PartName="/" + part, ContentType=content_type)
    return True


def normalize(data: bytes, now: datetime) -> bytes:
    """Форма в каноническом виде (R42) — вычищать лишнее безопасно, поэтому части перестраиваются,
    а не проверяются по спискам. Части архива — по allowlist имён (иначе 422 с причиной); в форму
    попадают только части, достижимые по связям от _rels/.rels, кроме удаляемых (custom.xml,
    эскиз, people, все части примечаний, customXml) — со связями и Override; свойства — новые
    core.xml (даты = now) и app.xml. Исправления (по исходному тексту, до удаления атрибутов) и
    метки шаблона в кодах полей — 422. Затем в каждой части: поля (_normalize_fields),
    гиперссылки (_normalize_links), якоря примечаний, permStart / permEnd, настройки, атрибуты
    PERSON_ATTRS, описания рисунков; изображения — без метаданных (_image_clean, повреждённое —
    422). Части без изменений — байт в байт. Результат проверяет assert_normalized."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as src:
            infos = [
                i for i in src.infolist() if not (i.filename.endswith("/") and not i.file_size)
            ]
            _raise(_entry_reasons(src, infos))
            raw = {i.filename.casefold(): (i.filename, src.read(i)) for i in infos}
    except _ZIP_ERRORS:
        raise AppError(422, DAMAGED) from None
    names = set(raw)
    trees = {
        low: _editable(body) for low, (name, body) in raw.items() if _entry_kind(name) == "xml"
    }
    keep = _reachable(trees, names, _DROPPED_RELS | frozenset(_PROPERTY_RELS))
    content = {low: trees[low] for low in keep if low in trees and low not in _PROPERTY_PARTS}
    if any(_tracked_changes(root) for root in content.values()):
        raise AppError(422, REVISIONS_COMMENTS)
    if any(_jinja_in_codes(root) for root in content.values()):
        raise AppError(422, ACTIVE_CONTENT + JINJA_IN_CODE)

    final = keep | set(_PROPERTY_PARTS)
    link_ids = {low: _link_ids(trees.get(_rels_of(low))) for low in content}  # до правки .rels
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as dst:
        for low, (name, body) in raw.items():
            if low not in keep or low in _PROPERTY_PARTS:
                continue
            root = content.get(low)
            if root is None:  # изображение — без метаданных (R45)
                clean = _image_clean(name, body)
                if clean is None:
                    raise AppError(422, ACTIVE_CONTENT + PART_NOT_ALLOWED)
                body = clean
            else:
                changed = _normalize_content(root, link_ids[low])
                if low.endswith(".rels"):
                    changed = _normalize_rels(root, low, keep, names) or changed
                elif low == CONTENT_TYPES:
                    changed = _normalize_content_types(root, final) or changed
                body = _serialize(root) if changed else body
            dst.writestr(zipfile.ZipInfo(name), body, zipfile.ZIP_DEFLATED)
        for part, body in (("docProps/core.xml", _core_xml(now)), ("docProps/app.xml", _APP_XML)):
            dst.writestr(zipfile.ZipInfo(part), body, zipfile.ZIP_DEFLATED)
    return out.getvalue()


# --- постусловие (R42): на сохраняемой форме и на каждой подставленной ДИ ---

_CP = "{http://schemas.openxmlformats.org/package/2006/metadata/core-properties}"
_DCTERMS = "{http://purl.org/dc/terms/}"
_XSI_TYPE = "{http://www.w3.org/2001/XMLSchema-instance}type"
_EP = "{http://schemas.openxmlformats.org/officeDocument/2006/extended-properties}"
_STAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z")


def _our_page_field(el: Any) -> bool:
    return (
        el.tag == _W_NS + "fldSimple"
        and list(el.attrib) == [_W_NS + "instr"]
        and el.get(_W_NS + "instr") in PAGE_FIELDS
    )


def _normal_form_reasons(root: Any, link_ids: frozenset[str]) -> Iterator[str]:
    """Разметка полей, кроме нашего номера страницы, атрибуты PERSON_ATTRS, атрибуты гиперссылки,
    которые normalize удаляет, и её связь не на внешнюю гиперссылку части (link_ids), ссылки
    DrawingML с атрибутами _DRAWING_LINK_DROPPED или по _bad_drawing_link (любое пространство
    имён)."""
    for el in root.iter():
        tag = _local(el.tag)
        if tag in _FIELD_MARKUP or (tag == "fldSimple" and not _our_page_field(el)):
            yield FIELD_MARKUP
        if any(_local(k) in PERSON_ATTRS for k in el.attrib):
            yield PERSON_DATA
        if tag == "hyperlink" and (
            any(_bad_link_attr(k, v) for k, v in el.attrib.items()) or _foreign_link(el, link_ids)
        ):
            yield LINK_ATTRS
        if tag in _DRAWING_LINKS and (
            any(_local(k) in _DRAWING_LINK_DROPPED for k in el.attrib)
            or _bad_drawing_link(el, link_ids)
        ):
            yield LINK_ATTRS
        if tag in _DRAWINGS and any(_local(k) in _DRAWING_TEXT for k in el.attrib):
            yield IMAGE_METADATA


def _properties_ok(low: str, root: Any) -> bool:
    """core.xml — только dcterms:created и dcterms:modified (W3CDTF), app.xml — только
    Application «Расчёт численности»."""
    kids = list(root)
    if root.attrib or (root.text or "").strip():
        return False
    if low == _PROPERTY_RELS["core-properties"][0].casefold():
        return (
            root.tag == _CP + "coreProperties"
            and [k.tag for k in kids] == [_DCTERMS + "created", _DCTERMS + "modified"]
            and all(
                dict(k.attrib) == {_XSI_TYPE: "dcterms:W3CDTF"}
                and len(k) == 0
                and _STAMP.fullmatch(k.text or "") is not None
                for k in kids
            )
        )
    return (
        root.tag == _EP + "Properties"
        and [k.tag for k in kids] == [_EP + "Application"]
        and kids[0].text == APPLICATION
        and not kids[0].attrib
        and len(kids[0]) == 0
    )


def assert_normalized(data: bytes) -> None:
    """Постусловие normalize: части архива и связи по allowlist (как при загрузке), основной
    документ — word/document.xml; нет fldChar / instrText / delInstrText / fldData / ffData
    (любое пространство имён), каждый fldSimple — {W}fldSimple с единственным {W}instr из
    PAGE_FIELDS; нет атрибутов PERSON_ATTRS, удаляемых атрибутов hyperlink, связей hyperlink и
    ссылок DrawingML не на внешнюю гиперссылку своей части, повторных Id связей, _DRAWING_TEXT
    у рисунков и метаданных PNG / JPEG в word/media/; нет удаляемых (custom.xml, эскиз,
    people, примечания, customXml) и недостижимых по связям частей; свойства — только даты и
    Application. Нарушение — 422 с короткими причинами без значений из файла (в worker —
    общая ошибка формы, jd_build)."""
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = [i for i in z.infolist() if not (i.filename.endswith("/") and not i.file_size)]
            found = _entry_reasons(z, infos, normal=True)
            trees = {
                i.filename.casefold(): _parse(z.read(i))
                for i in infos
                if _entry_kind(i.filename) == "xml"
            }
    except _ZIP_ERRORS:
        raise AppError(422, DAMAGED) from None
    names = {i.filename.casefold() for i in infos}
    for low, root in trees.items():
        tag = _local(root.tag)  # валидатор — по корню: Types только у [Content_Types].xml
        if tag == "Types":
            if low != CONTENT_TYPES or _content_types_bad(root):
                found.add(PART_NOT_ALLOWED)
        elif tag == "Relationships":
            found.update(_rels_reasons(root, low))
        else:
            found.update(_xml_reasons(root))
        found.update(_normal_form_reasons(root, _link_ids(trees.get(_rels_of(low)))))
        if low in _PROPERTY_PARTS and not _properties_ok(low, root):
            found.add(PROPERTIES)
    dropped = any(_DROPPED_PART.fullmatch(n) for n in names)
    if dropped or names - _reachable(trees, names, _DROPPED_RELS):
        found.add(PART_NOT_ALLOWED)
    _raise(found)
