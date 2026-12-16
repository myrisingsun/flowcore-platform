from enum import StrEnum


class Role(StrEnum):
    ADMIN = "admin"
    CALC_USER = "calc_user"
    VIEWER = "viewer"


# правка данных контура (ADR-22): «Администратор» и «Пользователь»; viewer — «Гость»
EDIT_ROLES = (Role.ADMIN, Role.CALC_USER)


def can_edit(role: str | None) -> bool:
    return role in {r.value for r in EDIT_ROLES}
