import json
import logging
import sys
from datetime import UTC, datetime

_STD_ATTRS = set(logging.makeLogRecord({}).__dict__) | {"message", "asctime", "taskName"}
# ФИО, контакты, текст ячейки «Матричное подчинение» и секреты в логи не попадают, даже если
# случайно переданы в extra.
_SENSITIVE = {
    "password",
    "passwd",
    "token",
    "secret",
    "authorization",
    "cookie",
    "fio",
    "full_name",
    "manager_fio",
    "email",
    "phone",
    "matrix_raw",
}


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        data: dict[str, object] = {
            "ts": datetime.fromtimestamp(record.created, UTC).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key, value in record.__dict__.items():
            if key in _STD_ATTRS:
                continue
            data[key] = "***" if key.lower() in _SENSITIVE else value
        if record.exc_info and record.exc_info[0] is not None:
            # Только тип исключения: текст может содержать данные запроса.
            data["exc_type"] = record.exc_info[0].__name__
        return json.dumps(data, ensure_ascii=False, default=str)


def configure_logging(level: str = "INFO") -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers = [handler]
    root.setLevel(level.upper())
    for name in ("uvicorn", "uvicorn.error"):
        lg = logging.getLogger(name)
        lg.handlers = []
        lg.propagate = True
    # access-лог uvicorn заменён собственным middleware (без query string)
    acc = logging.getLogger("uvicorn.access")
    acc.handlers = []
    acc.propagate = False


def get_logger(name: str) -> logging.Logger:
    return logging.getLogger(name)
