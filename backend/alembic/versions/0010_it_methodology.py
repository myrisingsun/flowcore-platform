"""ИТ-зрелость по методологии заказчика: шкала автоматизации 1–5 вместо 0–3.

Существующие оценки пересчитываются 0→1, 1→2, 2→3, 3→5; в comment дописывается пометка
« [пересчитано со шкалы 0–3: было N]» (пустой comment — только пометка). change_log не
меняется: в журнале остаются значения в той шкале, в которой их вводили.
Downgrade: 1→0, 2→1, 3→2, 4→2, 5→3, пометка удаляется.

Revision ID: 0010
Revises: 0009
Create Date: 2026-09-30
"""

from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None

TABLE = "process_it_assessments"
CHECK = "ck_process_it_assessments_automation"


def upgrade() -> None:
    op.drop_constraint(op.f(CHECK), TABLE, type_="check")
    op.execute(
        """
        UPDATE process_it_assessments SET
            comment = CASE
                WHEN comment IS NULL OR btrim(comment) = ''
                    THEN '[пересчитано со шкалы 0–3: было ' || automation || ']'
                ELSE comment || ' [пересчитано со шкалы 0–3: было ' || automation || ']'
            END,
            automation = CASE automation WHEN 0 THEN 1 WHEN 1 THEN 2 WHEN 2 THEN 3 ELSE 5 END
        """
    )
    op.create_check_constraint(op.f(CHECK), TABLE, "automation BETWEEN 1 AND 5")


def downgrade() -> None:
    op.drop_constraint(op.f(CHECK), TABLE, type_="check")
    op.execute(
        r"""
        UPDATE process_it_assessments SET
            comment = NULLIF(
                regexp_replace(comment, ' ?\[пересчитано со шкалы 0–3: было [0-3]\]$', ''), ''
            ),
            automation = CASE automation
                WHEN 1 THEN 0 WHEN 2 THEN 1 WHEN 3 THEN 2 WHEN 4 THEN 2 ELSE 3
            END
        """
    )
    op.create_check_constraint(op.f(CHECK), TABLE, "automation BETWEEN 0 AND 3")
