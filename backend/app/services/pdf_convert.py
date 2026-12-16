"""DOCX → PDF через LibreOffice (спринт 29, ADR-18): только в образе worker, в api его нет.

Пачка файлов — один запуск `soffice -env:UserInstallation=<профиль> --headless --norestore
--convert-to pdf --outdir <каталог> <файлы…>`. HOME и профиль LibreOffice — новый временный
каталог на каждый запуск (профиль не делится между запусками, не остаётся после них и не зависит
от XDG_CONFIG_HOME). Окружение soffice — только ENV_KEYS (без DATABASE_URL, SECRET_KEY и прочих
секретов процесса: soffice разбирает DOCX из формы, загруженной пользователем). Зависание: по
таймауту завершается вся группа процессов (soffice запускает soffice.bin дочерним) —
ConvertError. Нет результата по любому входному файлу — ConvertError. Вывод soffice не читается
и в журнал не пишется."""

import os
import shutil
import signal
import subprocess
import tempfile
from pathlib import Path

from app.core.logging import get_logger

log = get_logger(__name__)

SOFFICE_BATCH = 20  # файлов на один запуск soffice
SOFFICE_TIMEOUT = 120  # секунд на пачку
ENV_KEYS = ("PATH", "LANG", "LC_ALL", "TMPDIR")  # из окружения процесса, если заданы


class ConvertError(Exception):
    """Конвертация не удалась: нет soffice, таймаут или нет PDF по входному файлу."""


def _binary() -> str:
    found = shutil.which("soffice") or shutil.which("libreoffice")
    if found is None:
        raise ConvertError("soffice не найден")
    return found


def _kill_group(proc: subprocess.Popen[bytes]) -> None:
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait()


def _env(home: str) -> dict[str, str]:
    env = {key: os.environ[key] for key in ENV_KEYS if key in os.environ}
    env.setdefault("PATH", os.defpath)
    env["HOME"] = home
    return env


def convert(paths: list[Path], outdir: Path, timeout: int = SOFFICE_TIMEOUT) -> list[Path]:
    """PDF по каждому файлу в outdir (`<имя без расширения>.pdf`), в порядке paths. Имена
    входных файлов не должны повторяться без расширения."""
    binary = _binary()
    outdir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="soffice-home-") as home:
        command = [
            binary,
            f"-env:UserInstallation={Path(home).as_uri()}",
            "--headless",
            "--norestore",
            "--convert-to",
            "pdf",
            "--outdir",
            str(outdir),
            *map(str, paths),
        ]
        try:
            proc = subprocess.Popen(  # noqa: S603 — команда из констант и путей обработчика
                command,
                env=_env(home),
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,  # своя группа процессов: таймаут завершает всю
            )
        except OSError:
            raise ConvertError("soffice не запускается") from None
        try:
            code = proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            _kill_group(proc)
            log.warning("pdf_convert_timeout", extra={"files": len(paths), "timeout": timeout})
            raise ConvertError("таймаут soffice") from None
    result = [outdir / f"{p.stem}.pdf" for p in paths]
    missing = sum(not p.is_file() for p in result)
    if missing:
        log.warning("pdf_convert_missing", extra={"missing": missing, "exit_code": code})
        raise ConvertError("нет PDF по части файлов")
    return result
