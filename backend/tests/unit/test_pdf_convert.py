"""Конвертация DOCX → PDF через soffice (спринт 29): команда, свежий HOME, таймаут, нет
результата. soffice подменяется скриптом на Python в PATH (LibreOffice локально не ставится);
настоящая конвертация — tests/api/test_jobs.py::test_pdf_real (CI, job excel-formulas)."""

import json
import os
import sys
import time
from pathlib import Path

import pytest

from app.services import pdf_convert
from app.services.pdf_convert import ConvertError

# поддельный soffice: пишет аргументы и HOME в журнал, создаёт PDF по входным файлам;
# MODE=sleep — висит (и его дочерний процесс тоже), MODE=nothing — выходит без результата
FAKE = """#!{python}
import json, os, subprocess, sys, time
from pathlib import Path

log = Path({log!r})
args = sys.argv[1:]
mode = {mode!r}
if mode == "sleep":
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    (log / "child.pid").write_text(str(child.pid))
    time.sleep(60)
(log / "call.json").write_text(json.dumps({{"args": args, "env": dict(os.environ)}}))
if (Path(os.environ["HOME"]) / "probe").exists():
    sys.exit(3)
(Path(os.environ["HOME"]) / "probe").write_text("x")
if mode == "nothing":
    sys.exit(0)
outdir = Path(args[args.index("--outdir") + 1])
for name in args[args.index("--outdir") + 2:]:
    (outdir / (Path(name).stem + ".pdf")).write_bytes(b"%PDF-1.7 fake")
"""


def fake_soffice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str = "ok") -> Path:
    bin_dir, log = tmp_path / "bin", tmp_path / "log"
    bin_dir.mkdir()
    log.mkdir()
    script = bin_dir / "soffice"
    script.write_text(FAKE.format(python=sys.executable, log=str(log), mode=mode))
    script.chmod(0o755)
    monkeypatch.setenv("PATH", str(bin_dir))
    return log


def inputs(tmp_path: Path, *names: str) -> list[Path]:
    src = tmp_path / "in"
    src.mkdir()
    paths = [src / n for n in names]
    for p in paths:
        p.write_bytes(b"PK fake docx")
    return paths


def test_command_outputs_and_fresh_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    log = fake_soffice(tmp_path, monkeypatch)
    # C.UTF-8 есть везде: с отсутствующей локалью (ru_RU в slim-образах и на раннерах CI) Python
    # поддельного soffice сам добавил бы LC_CTYPE=C.UTF-8 (PEP 538)
    monkeypatch.setenv("LANG", "C.UTF-8")
    monkeypatch.setenv("SYNT_API_TOKEN", "synt-secret")  # секреты процесса soffice не получает
    paths = inputs(tmp_path, "00000.docx", "00001.docx")
    outdir = tmp_path / "out"
    result = pdf_convert.convert(paths, outdir, timeout=30)
    assert result == [outdir / "00000.pdf", outdir / "00001.pdf"]
    assert all(p.read_bytes().startswith(b"%PDF") for p in result)
    call = json.loads((log / "call.json").read_text())
    env = call["env"]
    home = Path(env["HOME"])
    assert call["args"] == [
        f"-env:UserInstallation={home.as_uri()}",
        "--headless",
        "--norestore",
        "--convert-to",
        "pdf",
        "--outdir",
        str(outdir),
        *map(str, paths),
    ]
    assert home != Path(os.environ.get("HOME", "/nonexistent"))
    assert env["PATH"] == os.environ["PATH"]
    assert env["LANG"] == "C.UTF-8"
    for secret in ("SYNT_API_TOKEN", "SECRET_KEY", "DATABASE_URL"):
        assert secret in os.environ  # SECRET_KEY / DATABASE_URL — из tests/conftest.py
        assert secret not in env, secret
    # __CF_USER_TEXT_ENCODING macOS добавляет сам при запуске процесса
    assert set(env) <= {"PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "__CF_USER_TEXT_ENCODING"}
    assert not home.exists()  # временный каталог удалён после конвертации
    # второй вызов — снова свежий HOME (поддельный soffice падает, если профиль уже есть)
    again = pdf_convert.convert(paths[:1], outdir)
    assert again == [outdir / "00000.pdf"]
    assert json.loads((log / "call.json").read_text())["env"]["HOME"] != env["HOME"]


def test_timeout_kills_process_group(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    log = fake_soffice(tmp_path, monkeypatch, mode="sleep")
    started = time.monotonic()
    with pytest.raises(ConvertError):
        pdf_convert.convert(inputs(tmp_path, "a.docx"), tmp_path / "out", timeout=2)
    assert time.monotonic() - started < 15
    pid = int((log / "child.pid").read_text())
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:  # дочерний процесс soffice тоже завершён
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            break
        time.sleep(0.1)
    else:
        pytest.fail("дочерний процесс soffice не завершён по таймауту")


def test_missing_output(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    fake_soffice(tmp_path, monkeypatch, mode="nothing")
    with pytest.raises(ConvertError):
        pdf_convert.convert(inputs(tmp_path, "a.docx"), tmp_path / "out", timeout=30)


def test_no_soffice(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PATH", str(tmp_path))
    with pytest.raises(ConvertError):
        pdf_convert.convert(inputs(tmp_path, "a.docx"), tmp_path / "out")


def test_constants() -> None:
    assert pdf_convert.SOFFICE_TIMEOUT == 120
    assert pdf_convert.SOFFICE_BATCH == 20
