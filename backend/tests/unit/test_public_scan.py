"""Сканер публичного дерева (`tools/public_scan.py`): запрещённое, разрешённое, архивы."""

import io
import subprocess
import sys
import zipfile
from pathlib import Path

from PIL import Image
from PIL.PngImagePlugin import PngInfo

from tests.support.public_scan import SCAN, load_scanner

ps = load_scanner()

# значения собираются во время выполнения, чтобы сканер не находил их в этом файле
ENTITY = "ОО" + "О «Ромашка»"
COMPLEX = "Ж" + "К «Лесной»"
PERSON = "Зюзюкин" + " Пётр Ильич"
HOME = "/Us" + "ers/someone/dev"
BRAND_WORD = "Синт" + "бренд"

ALLOW_TEXT = "[entities]\nБета\n\n[complexes]\nРечной парк\n\n[phrases]\nИванов Иван Иванович\n"


def _deny(tmp_path: Path):
    f = tmp_path / "deny.txt"
    f.write_text("# комментарий\n\nсинтбренд\nsynthbrand\n", encoding="utf-8")
    return ps.load_deny(f)


def _allow(tmp_path: Path):
    a = tmp_path / "allow.txt"
    a.write_text(ALLOW_TEXT, encoding="utf-8")
    n = tmp_path / "names.py"
    n.write_text('SURNAMES = (\n    "Иванов",\n    "Петров",\n)\n', encoding="utf-8")
    return ps.load_allow(a, n)


def _kinds(tmp_path: Path, text: str) -> list[str]:
    return [k for _, k in ps.scan_text(text, _deny(tmp_path), _allow(tmp_path))]


def test_exported_drops_private_and_history() -> None:
    got = ps.exported(
        [
            ".private/denylist.txt",
            "docs/sprints/S1.md",
            "backend/app/x.py",
            ".claude/settings.json",
            ".claude/rules/pii.md",
        ]
    )
    assert got == ["backend/app/x.py", ".claude/rules/pii.md"]


def test_deny_case_and_hyphen(tmp_path: Path) -> None:
    assert _kinds(tmp_path, BRAND_WORD + "-клуба") == ["deny"]
    assert _kinds(tmp_path, "SYNTHBRAND") == ["deny"]


def test_builtin_deny_without_file() -> None:
    pat = ps.load_deny(None)
    assert pat.search(HOME)
    assert not pat.search("обычный текст")


def test_entity_allowlist(tmp_path: Path) -> None:
    for ok in ("ООО «Демо Строй»", "ООО «Синт-1»", "ООО «Бета»"):
        assert _kinds(tmp_path, ok) == [], ok
    assert _kinds(tmp_path, ENTITY) == ["entity"]


def test_complex_allowlist(tmp_path: Path) -> None:
    assert _kinds(tmp_path, "ЖК «Речной парк»") == []
    assert _kinds(tmp_path, "ЖК «Синт-2»") == []
    assert _kinds(tmp_path, COMPLEX) == ["complex"]


def test_person_allowlist(tmp_path: Path) -> None:
    for ok in ("Иванов И. И.", "Иванова Анна Петровна", "Синт-Петров А.А."):
        assert _kinds(tmp_path, ok) == [], ok
    assert _kinds(tmp_path, PERSON) == ["person"]


def _zip_bytes(members: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        for name, data in members.items():
            zf.writestr(name, data)
    return buf.getvalue()


def test_docx_member_and_nested_zip(tmp_path: Path) -> None:
    (tmp_path / "a.docx").write_bytes(
        _zip_bytes({"word/document.xml": f"<w:t>клуб {BRAND_WORD}</w:t>".encode()})
    )
    # имя члена во вложенном архиве — cp866 без флага utf-8: подменяем ASCII-имя в байтах
    placeholder = "AAAAAAAAA.txt"
    inner = _zip_bytes({placeholder: b"x"}).replace(
        placeholder.encode(), "синтбренд.txt".encode("cp866")
    )
    (tmp_path / "b.zip").write_bytes(_zip_bytes({"in/inner.zip": inner}))
    found = ps.scan_tree(tmp_path, ["a.docx", "b.zip"], _deny(tmp_path), _allow(tmp_path))
    assert {f.path for f in found} == {"a.docx", "b.zip"}
    assert all(f.kind == "deny" for f in found)


def test_pdf_always_reported(tmp_path: Path) -> None:
    (tmp_path / "x.pdf").write_bytes(b"%PDF-1.4\n")
    found = ps.scan_file(tmp_path, "x.pdf", _deny(tmp_path), _allow(tmp_path))
    assert [f.kind for f in found] == ["pdf"]


def test_png_text_chunk(tmp_path: Path) -> None:
    meta = PngInfo()
    meta.add_text("Author", BRAND_WORD)
    Image.new("RGB", (2, 2)).save(tmp_path / "i.png", pnginfo=meta)
    found = ps.scan_file(tmp_path, "i.png", _deny(tmp_path), _allow(tmp_path))
    assert [f.kind for f in found] == ["deny"]


def test_cli_prints_no_values(tmp_path: Path) -> None:
    (tmp_path / "f.txt").write_text(ENTITY + "\n", encoding="utf-8")
    allow = tmp_path / "allow.txt"
    allow.write_text(ALLOW_TEXT, encoding="utf-8")
    names = tmp_path / "names.py"
    names.write_text('SURNAMES = ("Иванов",)\n', encoding="utf-8")
    res = subprocess.run(  # noqa: S603
        [sys.executable, str(SCAN), str(tmp_path), "--allow", str(allow), "--names", str(names)],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 1
    assert "Ромашка" not in res.stdout + res.stderr
    assert "entity" in res.stdout


def test_print_excluded() -> None:
    res = subprocess.run(  # noqa: S603
        [sys.executable, str(SCAN), ".", "--print-excluded"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert res.returncode == 0
    assert res.stdout.splitlines() == list(ps.EXCLUDED)


def _run_cli(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(  # noqa: S603
        [sys.executable, str(SCAN), *args], capture_output=True, text=True, check=False
    )


def _tiny_allow(tmp_path: Path) -> tuple[str, str]:
    allow = tmp_path / "allow.txt"
    allow.write_text(ALLOW_TEXT, encoding="utf-8")
    names = tmp_path / "names.py"
    names.write_text('SURNAMES = ("Иванов",)\n', encoding="utf-8")
    return str(allow), str(names)


def test_cli_deny_hit_prints_no_term(tmp_path: Path) -> None:
    root = tmp_path / "tree"
    root.mkdir()
    (root / "f.txt").write_text(f"клуб {BRAND_WORD}\n", encoding="utf-8")
    deny = tmp_path / "deny.txt"
    deny.write_text("синтбренд\n", encoding="utf-8")
    allow, names = _tiny_allow(tmp_path)
    res = _run_cli(str(root), "--deny", str(deny), "--allow", allow, "--names", names)
    assert res.returncode == 1
    assert "deny" in res.stdout
    assert BRAND_WORD.lower() not in (res.stdout + res.stderr).lower()


def test_directory_scan_reports_excluded(tmp_path: Path) -> None:
    root = tmp_path / "tree"
    (root / ".private").mkdir(parents=True)
    (root / ".private" / "x.txt").write_text("чисто\n", encoding="utf-8")
    (root / "ok.txt").write_text("чисто\n", encoding="utf-8")
    allow, names = _tiny_allow(tmp_path)
    res = _run_cli(str(root), "--allow", allow, "--names", names)
    assert res.returncode == 1
    assert res.stdout.splitlines() == [".private/x.txt  excluded"]


def test_run_split_across_tags(tmp_path: Path) -> None:
    doc = f"<w:p><w:r><w:t>клуб Синт</w:t></w:r><w:r><w:t>{BRAND_WORD[4:]}</w:t></w:r></w:p>"
    ent = "<w:p><w:r><w:t>ООО </w:t></w:r><w:r><w:t>«Ромашка»</w:t></w:r></w:p>"
    (tmp_path / "a.docx").write_bytes(
        _zip_bytes({"word/document.xml": doc.encode(), "word/b.xml": ent.encode()})
    )
    found = ps.scan_file(tmp_path, "a.docx", _deny(tmp_path), _allow(tmp_path))
    assert {f.kind for f in found} == {"deny", "entity"}


def test_png_text_after_idat_and_exif_xp(tmp_path: Path) -> None:
    img = Image.new("RGB", (2, 2))
    exif = img.getexif()
    exif[0x9C9D] = BRAND_WORD.encode("utf-16le")  # XPAuthor
    img.save(tmp_path / "e.jpg", exif=exif)
    found = ps.scan_file(tmp_path, "e.jpg", _deny(tmp_path), _allow(tmp_path))
    assert [f.kind for f in found] == ["deny"]
    buf = io.BytesIO()
    Image.new("RGB", (2, 2)).save(buf, "PNG")
    raw = buf.getvalue()
    chunk_data = b"Comment\x00" + BRAND_WORD.encode()
    import struct
    import zlib

    chunk = (
        struct.pack(">I", len(chunk_data))
        + b"tEXt"
        + chunk_data
        + struct.pack(">I", zlib.crc32(b"tEXt" + chunk_data))
    )
    iend = raw.rindex(b"\x00\x00\x00\x00IEND")
    (tmp_path / "t.png").write_bytes(raw[:iend] + chunk + raw[iend:])
    found = ps.scan_file(tmp_path, "t.png", _deny(tmp_path), _allow(tmp_path))
    assert [f.kind for f in found] == ["deny"]


def test_zip_name_cp1251_without_flag(tmp_path: Path) -> None:
    placeholder = "AAAAAAAAA.txt"
    name = (BRAND_WORD.lower() + ".txt").encode("cp1251")
    assert len(name) == len(placeholder)
    (tmp_path / "z.zip").write_bytes(
        _zip_bytes({placeholder: b"x"}).replace(placeholder.encode(), name)
    )
    found = ps.scan_file(tmp_path, "z.zip", _deny(tmp_path), _allow(tmp_path))
    assert any(f.kind == "deny" for f in found)


def test_bad_denylist_line_reports_only_number(tmp_path: Path) -> None:
    for text in ("секрет(\n", "(?i)секрет\n"):
        f = tmp_path / "bad.txt"
        f.write_text("# c\n" + text, encoding="utf-8")
        try:
            ps.load_deny(f)
        except ValueError as err:
            assert "секрет" not in str(err)
            assert "2" in str(err)
        else:
            raise AssertionError(text)


def test_entity_false_positive_shapes(tmp_path: Path) -> None:
    form = "ОО" + "О"
    shapes = (
        f'("УК АЛЬФА {form}", "УК БЕТА {form}")',  # имя начиналось бы с запятой
        f'["{form}", "", "Синт-Отдел"]',  # пустая запись в списке
        "СТ" + 'ИП "Синт-Пример"',  # форма — окончание другого слова
    )
    for text in shapes:
        assert _kinds(tmp_path, text) == [], text
    assert _kinds(tmp_path, f"{form} «Ромашка»") == ["entity"]


def test_deny_or_none_without_file(monkeypatch, tmp_path: Path) -> None:
    from tests.support import public_scan as helper

    monkeypatch.setattr(helper, "DENYLIST", tmp_path / "нет.txt")
    assert helper.deny_or_none() is None
    f = tmp_path / "deny.txt"
    f.write_text("синтбренд\n", encoding="utf-8")
    monkeypatch.setattr(helper, "DENYLIST", f)
    pat = helper.deny_or_none()
    assert pat is not None and pat.search(BRAND_WORD)
