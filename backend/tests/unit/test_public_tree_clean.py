"""Защитный тест: в публичной части дерева git нет запрещённого и чужих имён.

Сканер `tools/public_scan.py` проходит все файлы `git ls-files`, кроме исключённых из выгрузки
(`exported`): текст, архивы (`.docx` / `.xlsx` / `.zip`), метаданные картинок; любой PDF —
находка. Запрещённое — `.private/denylist.txt` (нет файла — встроенный нейтральный набор);
юрлица, ЖК и ФИО — только из `tools/public_allow.txt`, демо-набора и синтетики «Синт-…».
В сообщении — только путь, место и вид находки, без значений.
"""

import subprocess

from tests.support.public_scan import DENYLIST, REPO, load_scanner


def _tracked() -> list[str]:
    out = subprocess.run(  # noqa: S603
        ["git", "-C", str(REPO), "ls-files", "-z"],  # noqa: S607
        capture_output=True,
        check=True,
    ).stdout
    return sorted(p.decode("utf-8") for p in out.split(b"\0") if p)


def test_public_tree_clean() -> None:
    ps = load_scanner()
    deny = ps.load_deny(DENYLIST if DENYLIST.is_file() else None)
    allow = ps.load_allow(
        REPO / "tools" / "public_allow.txt", REPO / "backend" / "app" / "demo" / "names.py"
    )
    rels = ps.exported(_tracked())
    assert rels, "git ls-files пуст"
    found = ps.scan_tree(REPO, rels, deny, allow)
    lines = [f"{f.path}:{f.where} {f.kind}" if f.where else f"{f.path} {f.kind}" for f in found]
    assert not lines, f"Находки в публичном дереве ({len(found)}):\n" + "\n".join(lines)
