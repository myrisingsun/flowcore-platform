"""Название связи необязательно (спринт 41, ADR-31).

process_flow.name может быть пустым: проверка ck_process_flow_name_length — 0…500 символов.
Связь без названия — name = '' и name_key = '' (уникальность (contour, концы, name_key)
остаётся: одна безымянная связь на пару концов).

Downgrade: безымянные связи получают название '—' (name и name_key); если такое название уже
занято у связи с теми же концами, — '— ' || id::text. Затем проверка возвращается к 1…500.

Revision ID: 0032
Revises: 0031
Create Date: 2026-12-07
"""

from alembic import op

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None

CK = "ck_process_flow_name_length"


def upgrade() -> None:
    op.drop_constraint(op.f(CK), "process_flow", type_="check")
    op.create_check_constraint(op.f(CK), "process_flow", "char_length(name) BETWEEN 0 AND 500")


def downgrade() -> None:
    op.execute(
        """
        UPDATE process_flow f
           SET name = CASE WHEN EXISTS (
                   SELECT 1 FROM process_flow d
                    WHERE d.id <> f.id AND d.contour = f.contour AND d.name_key = '—'
                      AND d.source_number IS NOT DISTINCT FROM f.source_number
                      AND d.source_text IS NOT DISTINCT FROM f.source_text
                      AND d.target_number IS NOT DISTINCT FROM f.target_number
                      AND d.target_text IS NOT DISTINCT FROM f.target_text
               ) THEN '— ' || f.id::text ELSE '—' END,
               name_key = CASE WHEN EXISTS (
                   SELECT 1 FROM process_flow d
                    WHERE d.id <> f.id AND d.contour = f.contour AND d.name_key = '—'
                      AND d.source_number IS NOT DISTINCT FROM f.source_number
                      AND d.source_text IS NOT DISTINCT FROM f.source_text
                      AND d.target_number IS NOT DISTINCT FROM f.target_number
                      AND d.target_text IS NOT DISTINCT FROM f.target_text
               ) THEN '— ' || f.id::text ELSE '—' END
         WHERE f.name = ''
        """
    )
    op.drop_constraint(op.f(CK), "process_flow", type_="check")
    op.create_check_constraint(op.f(CK), "process_flow", "char_length(name) BETWEEN 1 AND 500")
