"""Флаг «требует уточнения» — только по владельцу и менеджеру.

Прежде needs_clarification ставился при «[уточнить» в любом текстовом поле процесса (почти все
процессы — из-за колонки «Методолог»). Upgrade пересчитывает флаг у загруженных процессов всех
контуров: «[уточнить» (без учёта регистра) в owner или manager.
Downgrade — по прежнему правилу: любое из полей, которые проверял импорт.

Revision ID: 0011
Revises: 0010
Create Date: 2026-10-01
"""

from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

NEW_FIELDS = ("owner", "manager")
OLD_FIELDS = (
    "name",
    "kind",
    "business_unit",
    "responsible_unit",
    "owner",
    "manager",
    "methodologist",
    "it_level",
    "direction",
    "map_code",
    "note",
)


def _recalc(fields: tuple[str, ...]) -> None:
    cond = " OR ".join(f"coalesce(strpos(lower({f}), '[уточнить'), 0) > 0" for f in fields)
    op.execute(f"UPDATE processes SET needs_clarification = ({cond})")  # noqa: S608


def upgrade() -> None:
    _recalc(NEW_FIELDS)


def downgrade() -> None:
    _recalc(OLD_FIELDS)
