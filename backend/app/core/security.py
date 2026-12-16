from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError

TOKEN_TTL = timedelta(hours=8)
COOKIE_NAME = "access_token"
_ALGORITHM = "HS256"

_hasher = PasswordHasher()  # argon2id по умолчанию
# Хеш-пустышка для выравнивания времени ответа при неизвестном логине.
_DUMMY_HASH = _hasher.hash("dummy-password-for-timing")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str | None, password: str) -> bool:
    try:
        return _hasher.verify(password_hash or _DUMMY_HASH, password) and password_hash is not None
    except (VerificationError, InvalidHashError):
        return False


def create_access_token(user_id: str, role: str, secret: str, session_version: int = 0) -> str:
    """sv — users.session_version на момент выдачи: смена значения отзывает токен."""
    now = datetime.now(UTC)
    payload = {
        "sub": user_id,
        "role": role,
        "sv": session_version,
        "iat": now,
        "exp": now + TOKEN_TTL,
    }
    return jwt.encode(payload, secret, algorithm=_ALGORITHM)


def decode_access_token(token: str, secret: str) -> dict[str, object] | None:
    try:
        return jwt.decode(
            token, secret, algorithms=[_ALGORITHM], options={"require": ["exp", "sub"]}
        )
    except jwt.PyJWTError:
        return None
