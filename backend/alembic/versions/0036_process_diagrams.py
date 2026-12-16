"""Схема процесса — файл BPMN или PDF на карточке бизнес-процесса (спринт 53).

process_diagrams: один файл на (contour, number); без FK на processes — схема переживает
удаление ветки и появляется снова при создании процесса с тем же номером. Содержимое — bytea
(до 10 МБ). change_log — entity 'process' (уже разрешена), поля diagram_upload /
diagram_delete, значения только bpmn / pdf.

Downgrade удаляет таблицу и записи change_log по схемам.

Revision ID: 0036
Revises: 0035
Create Date: 2026-12-15
"""

import sqlalchemy as sa

from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None

T = "process_diagrams"


def upgrade() -> None:
    op.create_table(
        T,
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("number", sa.String(50), nullable=False),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("uploaded_by", sa.Uuid(), nullable=True),
        sa.Column(
            "uploaded_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.PrimaryKeyConstraint("contour", "number", name=op.f(f"pk_{T}")),
        sa.ForeignKeyConstraint(
            ["contour"], ["contours.code"], name=op.f(f"fk_{T}_contour_contours")
        ),
        sa.ForeignKeyConstraint(
            ["uploaded_by"],
            ["users.id"],
            name=op.f(f"fk_{T}_uploaded_by_users"),
            ondelete="SET NULL",
        ),
        sa.CheckConstraint("kind IN ('bpmn','pdf')", name=op.f(f"ck_{T}_kind")),
    )


def downgrade() -> None:
    op.execute(
        "DELETE FROM change_log WHERE entity = 'process' "
        "AND field IN ('diagram_upload','diagram_delete')"
    )
    op.drop_table(T)
