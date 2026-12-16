#!/usr/bin/env python3
"""Сканер публичного дерева: названия прежнего заказчика, юрлица, ЖК, ФИО, PDF, метаданные.

Только stdlib (+ Pillow для метаданных картинок), без импорта `app`. Значения находок
никогда не печатаются — только путь, место и вид.
"""

from __future__ import annotations

import argparse
import ast
import io
import re
import subprocess
import sys
import zipfile
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

EXCLUDED: tuple[str, ...] = (
    ".private/",
    "docs/sprints/",
    "docs/superpowers/",
    ".superpowers/",
    "docs/reference/",
    ".claude/settings.json",
    ".claude/settings.local.json",
    ".claude/worktrees/",
    "docs/SYSTEM_DESIGN.html",
)

Kind = Literal["deny", "entity", "complex", "person", "pdf", "unreadable", "excluded"]

# Домашние каталоги пользователей — запрещены всегда, даже без файла запретов;
# регистр важен (иначе совпадёт «/users/…» в импортах).
BUILTIN_DENY = r"(?-i:/Users/[a-z])"

ENTITY_RE = re.compile(
    r"(?<![А-Яа-яЁёA-Za-z0-9])(?:ООО|АО|ПАО|ЗАО|НКО|АНО|ИП|ГУП|МУП|ФГУП)"
    r"\s*[«\"„]([А-Яа-яЁёA-Za-z0-9][^»\"“]{0,59})[»\"“]"
)
COMPLEX_RES = (
    re.compile(r"ЖК\s*[«\"]([^»\"]{1,40})[»\"]"),
    re.compile(r"ЖК\s+([А-ЯЁ][а-яё]+)"),
)
PERSON_RES = (
    re.compile(r"\b([А-ЯЁ][а-яё]+)\s+[А-ЯЁ][а-яё]+\s+[А-ЯЁ][а-яё]+(?:вич|вна|чна|ич)\b"),
    re.compile(r"\b([А-ЯЁ][а-яё]{2,})\s+[А-ЯЁ]\.\s?[А-ЯЁ]\."),
)
GLOBAL_FLAGS_RE = re.compile(r"\(\?[aiLmsux]+\)")
XP_TAGS = (0x9C9B, 0x9C9C, 0x9C9D, 0x9C9E, 0x9C9F)  # XPTitle, Comment, Author, Keywords, Subject
EXIF_IFDS = (0x8769, 0x8825)  # Exif, GPS
PARA_END_RE = re.compile(r"</(?:w:p|a:p|text:p|row|si|c)>")
TAG_RE = re.compile(r"<[^>]+>")
FICTIONAL_PREFIXES = ("Синт", "Демо", "Тест")
ARCHIVE_SUFFIXES = (".docx", ".xlsx", ".zip", ".pptx", ".odt", ".ods")
IMAGE_SUFFIXES = (
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".tif",
    ".tiff",
    ".bmp",
    ".ico",
)


@dataclass(frozen=True)
class Finding:
    path: str
    where: str
    kind: Kind


@dataclass(frozen=True)
class Allow:
    entities: frozenset[str]
    complexes: frozenset[str]
    surnames: frozenset[str]
    phrases: frozenset[str]


def exported(paths: Iterable[str]) -> list[str]:
    return [p for p in paths if not p.startswith(EXCLUDED)]


def load_deny(path: Path | None) -> re.Pattern[str]:
    parts = [BUILTIN_DENY]
    if path is not None and path.is_file():
        for no, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if GLOBAL_FLAGS_RE.search(line):
                raise ValueError(f"denylist: глобальные флаги в строке {no}")
            try:
                re.compile(line)
            except re.error:
                raise ValueError(f"denylist: некорректное выражение в строке {no}") from None
            parts.append(line)
    return re.compile("|".join(f"(?:{p})" for p in parts), re.IGNORECASE)


def load_allow(allow_file: Path, names_py: Path) -> Allow:
    sections: dict[str, set[str]] = {
        "entities": set(),
        "complexes": set(),
        "phrases": set(),
    }
    current: str | None = None
    for raw in allow_file.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("[") and line.endswith("]"):
            current = line[1:-1]
            sections.setdefault(current, set())
        elif current is not None:
            sections[current].add(line)
    surnames: set[str] = set()
    if names_py.is_file():
        for node in ast.parse(names_py.read_text(encoding="utf-8")).body:
            if isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "SURNAMES" for t in node.targets
            ):
                surnames = set(ast.literal_eval(node.value))
    return Allow(
        frozenset(sections["entities"]),
        frozenset(sections["complexes"]),
        frozenset(surnames),
        frozenset(sections["phrases"]),
    )


def _fictional(name: str) -> bool:
    return name.startswith(FICTIONAL_PREFIXES)


def _complex_ok(name: str, allow: Allow) -> bool:
    if _fictional(name) or name in allow.complexes:
        return True
    return any(c.startswith(name + " ") for c in allow.complexes)


def _person_ok(line: str, m: re.Match[str], allow: Allow) -> bool:
    surname = m.group(1)
    if line[: m.start()].endswith("Синт-") or surname.startswith("Синт"):
        return True
    if surname in allow.surnames or (surname.endswith("а") and surname[:-1] in allow.surnames):
        return True
    return m.group(0) in allow.phrases


def scan_text(text: str, deny: re.Pattern[str] | None, allow: Allow) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    for no, line in enumerate(text.splitlines(), 1):
        if deny is not None and deny.search(line):
            out.append((no, "deny"))
        for m in ENTITY_RE.finditer(line):
            name = m.group(1)
            if not (_fictional(name) or name in allow.entities):
                out.append((no, "entity"))
        for rx in COMPLEX_RES:
            for m in rx.finditer(line):
                if not _complex_ok(m.group(1), allow):
                    out.append((no, "complex"))
        for rx in PERSON_RES:
            for m in rx.finditer(line):
                if not _person_ok(line, m, allow):
                    out.append((no, "person"))
    return out


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return data.decode("cp1251", "replace")


def _scan_str(path: str, where: str, text: str, deny, allow) -> list[Finding]:
    return [
        Finding(path, f"{where}:{no}" if where else str(no), kind)  # type: ignore[arg-type]
        for no, kind in scan_text(text, deny, allow)
    ]


def _member_names(info: zipfile.ZipInfo) -> list[str]:
    """Имя члена архива во всех вероятных кодировках (без флага utf-8 — cp437 как есть)."""
    if info.flag_bits & 0x800:
        return [info.filename]
    names = [info.filename]
    try:
        raw = info.filename.encode("cp437")
    except UnicodeEncodeError:
        return names
    for enc in ("utf-8", "cp866", "cp1251"):
        try:
            names.append(raw.decode(enc))
        except UnicodeDecodeError:
            continue
    return names


def _scan_zip(path: str, where: str, data: bytes, deny, allow) -> list[Finding]:
    found: list[Finding] = []
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        for idx, info in enumerate(zf.infolist()):
            if info.is_dir():
                continue
            here = f"{where}>#{idx}" if where else f"#{idx}"
            names = _member_names(info)
            for name in names:
                found += _scan_str(path, f"{here}:name", name, deny, allow)
            found += _scan_blob(path, here, names[-1], zf.read(info), deny, allow)
    return found


def _strings(value: object) -> list[str]:
    if isinstance(value, str):
        out = [value]
        try:  # tEXt в PNG — latin-1; utf-8 внутри читается как «мойбаке»
            out.append(value.encode("latin-1").decode("utf-8"))
        except (UnicodeEncodeError, UnicodeDecodeError):
            pass
        return out
    if isinstance(value, bytes):
        return [_decode(value)]
    if isinstance(value, dict):
        return [s for v in value.values() for s in _strings(v)]
    if isinstance(value, (list, tuple, set)):
        return [s for v in value for s in _strings(v)]
    return []


def _scan_image(path: str, where: str, data: bytes, deny, allow) -> list[Finding]:
    try:
        from PIL import Image
    except ImportError:
        return [Finding(path, where, "unreadable")]
    texts: list[str] = []
    with Image.open(io.BytesIO(data)) as img:
        img.load()  # текстовые чанки PNG после IDAT читаются только после загрузки
        texts += _strings(img.info)
        texts += _strings(getattr(img, "text", {}))
        exif = img.getexif()
        texts += _strings(dict(exif))
        for tag in XP_TAGS:
            raw = exif.get(tag)
            if isinstance(raw, bytes):
                texts.append(raw.decode("utf-16le", "replace"))
        for ifd in EXIF_IFDS:
            texts += _strings(dict(exif.get_ifd(ifd)))
    return _scan_str(
        path, f"{where}:meta" if where else "meta", "\n".join(dict.fromkeys(texts)), deny, allow
    )


def _scan_xml(path: str, where: str, text: str, deny, allow) -> list[Finding]:
    plain = TAG_RE.sub("", PARA_END_RE.sub("\n", text))
    return _scan_str(path, f"{where}:text" if where else "text", plain, deny, allow)


def _scan_blob(path: str, where: str, name: str, data: bytes, deny, allow) -> list[Finding]:
    low = name.lower()
    try:
        if low.endswith(".pdf"):
            return [Finding(path, where, "pdf")]
        if low.endswith(ARCHIVE_SUFFIXES) or data[:4] == b"PK\x03\x04":
            return _scan_zip(path, where, data, deny, allow)
        if low.endswith(IMAGE_SUFFIXES):
            return _scan_image(path, where, data, deny, allow)
    except Exception:  # noqa: BLE001 — битый архив или картинка: сообщаем, не падаем
        return [Finding(path, where, "unreadable")]
    text = _decode(data)
    found = _scan_str(path, where, text, deny, allow)
    if low.endswith((".xml", ".rels")):
        found += _scan_xml(path, where, text, deny, allow)
    return found


def scan_file(root: Path, rel: str, deny, allow) -> list[Finding]:
    found = _scan_str(rel, "path", rel, deny, allow)
    try:
        data = (root / rel).read_bytes()
    except OSError:
        return [*found, Finding(rel, "", "unreadable")]
    found += _scan_blob(rel, "", rel, data, deny, allow)
    return list(dict.fromkeys(found))


def scan_tree(root: Path, rels: Iterable[str], deny, allow) -> list[Finding]:
    found: list[Finding] = []
    for rel in rels:
        found += scan_file(root, rel, deny, allow)
    return found


def _list_files(root: Path, git_ls: bool) -> list[str]:
    if git_ls:
        out = subprocess.run(  # noqa: S603
            ["git", "-C", str(root), "ls-files", "-z"],  # noqa: S607
            capture_output=True,
            check=True,
        ).stdout
        return exported(sorted(p.decode("utf-8") for p in out.split(b"\0") if p))
    # обычный каталог (выгрузка): исключённые пути не отбрасываются, а попадают в находки
    rels = [
        p.relative_to(root).as_posix()
        for p in root.rglob("*")
        if p.is_file() and ".git" not in p.relative_to(root).parts
    ]
    return sorted(rels)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path)
    ap.add_argument("--deny", type=Path)
    ap.add_argument("--allow", type=Path)
    ap.add_argument("--names", type=Path)
    ap.add_argument("--git-ls", action="store_true")
    ap.add_argument("--print-excluded", action="store_true")
    args = ap.parse_args(argv)
    if args.print_excluded:
        print("\n".join(EXCLUDED))
        return 0
    root: Path = args.root
    here = Path(__file__).resolve().parent
    try:
        deny = load_deny(args.deny or root / ".private" / "denylist.txt")
    except ValueError as err:
        print(err, file=sys.stderr)
        return 2
    allow = load_allow(
        args.allow or here / "public_allow.txt",
        args.names or root / "backend" / "app" / "demo" / "names.py",
    )
    rels = _list_files(root, args.git_ls)
    found = [Finding(r, "", "excluded") for r in rels if r.startswith(EXCLUDED)]
    found += scan_tree(root, [r for r in rels if not r.startswith(EXCLUDED)], deny, allow)
    for f in found:
        print(f"{f.path}:{f.where}  {f.kind}" if f.where else f"{f.path}  {f.kind}")
    counts: dict[str, int] = {}
    for f in found:
        counts[f.kind] = counts.get(f.kind, 0) + 1
    print(
        "итого: " + (", ".join(f"{k} {v}" for k, v in sorted(counts.items())) or "чисто"),
        file=sys.stderr,
    )
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
