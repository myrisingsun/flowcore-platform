import json
import logging

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.core.logging import JsonFormatter
from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)


def test_argon2id_hash_and_verify() -> None:
    h = hash_password("s3cret-pass")
    assert h.startswith("$argon2id$")
    assert verify_password(h, "s3cret-pass")
    assert not verify_password(h, "other")
    assert not verify_password(None, "s3cret-pass")


def test_jwt_roundtrip_and_tamper() -> None:
    secret = "s" * 32
    token = create_access_token("abc", "admin", secret)
    claims = decode_access_token(token, secret)
    assert claims is not None and claims["sub"] == "abc" and claims["role"] == "admin"
    assert decode_access_token(token, "x" * 32) is None
    assert decode_access_token(token + "a", secret) is None


def test_settings_require_secrets(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in ("DATABASE_URL", "SECRET_KEY", "ENV", "COOKIE_SECURE"):
        monkeypatch.delenv(var, raising=False)
    with pytest.raises(ValidationError):
        Settings()  # type: ignore[call-arg]
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://x@h/db")
    monkeypatch.setenv("SECRET_KEY", "short")
    with pytest.raises(ValidationError):
        Settings()  # type: ignore[call-arg]
    monkeypatch.setenv("SECRET_KEY", "k" * 32)
    s = Settings()  # type: ignore[call-arg]
    assert s.COOKIE_SECURE is True and s.ENV == "local"


def test_json_log_redacts_sensitive_fields() -> None:
    rec = logging.LogRecord("t", logging.INFO, __file__, 1, "событие", None, None)
    rec.password = "hunter2"  # type: ignore[attr-defined]
    rec.full_name = "Иванов Иван"  # type: ignore[attr-defined]
    rec.user_id = "u1"  # type: ignore[attr-defined]
    out = json.loads(JsonFormatter().format(rec))
    assert out["message"] == "событие"
    assert out["password"] == "***" and out["full_name"] == "***"
    assert out["user_id"] == "u1"
    assert "hunter2" not in json.dumps(out) and "Иванов" not in json.dumps(out)


def test_json_log_redacts_contacts_and_matrix_cell() -> None:
    """Почта, телефон и текст ячейки «Матричное подчинение» — ПДн: маскируются, даже если
    случайно переданы в extra (аудит безопасности спринта 30)."""
    rec = logging.LogRecord("t", logging.INFO, __file__, 1, "событие", None, None)
    rec.email = "synt-001@example.invalid"  # type: ignore[attr-defined]
    rec.phone = "+7 000 000-00-01"  # type: ignore[attr-defined]
    rec.matrix_raw = "Синт-Сотрудник 001"  # type: ignore[attr-defined]
    out = json.loads(JsonFormatter().format(rec))
    assert out["email"] == out["phone"] == out["matrix_raw"] == "***"
    text = json.dumps(out, ensure_ascii=False)
    assert "synt-001" not in text and "000-00-01" not in text and "Синт-Сотрудник" not in text
