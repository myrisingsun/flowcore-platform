"""Модуль рисков, спринт 19 (доработка) — происхождение выбора должностей у рисков
и правил реагирования.

- risk.risks.owner_position_origin: auto — должность владельца сопоставлена по тексту,
  manual — выбрана в карточке (в т.ч. снята: null с manual); ручной выбор не меняют
  досопоставление, повторная загрузка книги, оргструктуры и перечня процессов;
- risk.risks.control_positions_manual / control_positions_excluded: должности контроля,
  выбранные вручную, и снятые вручную (автосопоставление их не возвращает);
- risk.grade_rule_positions.origin принимает 'excluded' — должность «кто реагирует»,
  снятая вручную (строка остаётся как исключение и не выводится как связь).

Прежние должности владельца считаются автосопоставленными.

Отдельная миграция, а не правка 0016: гвард защищённых файлов запрещает менять
существующие миграции.

Downgrade удаляет колонки и исключения правил.

Revision ID: 0017
Revises: 0016
Create Date: 2026-10-17
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None

S = "risk"
GRP = "grade_rule_positions"


def _json_list(name: str) -> sa.Column:
    return sa.Column(name, JSONB(), server_default=sa.text("'[]'::jsonb"), nullable=False)


def upgrade() -> None:
    op.add_column("risks", sa.Column("owner_position_origin", sa.String(10)), schema=S)
    op.add_column("risks", _json_list("control_positions_manual"), schema=S)
    op.add_column("risks", _json_list("control_positions_excluded"), schema=S)
    op.execute(
        f"UPDATE {S}.risks SET owner_position_origin = 'auto' WHERE owner_position_key IS NOT NULL"
    )
    op.create_check_constraint(
        op.f("ck_risks_owner_position_origin"),
        "risks",
        "owner_position_origin IN ('auto', 'manual')",
        schema=S,
    )
    op.drop_constraint(op.f("ck_grade_rule_positions_origin"), GRP, type_="check", schema=S)
    op.create_check_constraint(
        op.f("ck_grade_rule_positions_origin"),
        GRP,
        "origin IN ('file', 'manual', 'auto', 'excluded')",
        schema=S,
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM {S}.{GRP} WHERE origin = 'excluded'")
    op.drop_constraint(op.f("ck_grade_rule_positions_origin"), GRP, type_="check", schema=S)
    op.create_check_constraint(
        op.f("ck_grade_rule_positions_origin"),
        GRP,
        "origin IN ('file', 'manual', 'auto')",
        schema=S,
    )
    op.drop_constraint(op.f("ck_risks_owner_position_origin"), "risks", type_="check", schema=S)
    for col in ("control_positions_excluded", "control_positions_manual", "owner_position_origin"):
        op.drop_column("risks", col, schema=S)
