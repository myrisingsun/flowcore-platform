"""Модуль рисков, спринт 20 — мероприятия и контроль исполнения (FR-A-01…11).

- risk.actions: эффект (на вероятность / последствия / оба), ответственный и
  соисполнители — должности контура (ключи), сроки план/факт, бюджет (₽), эскалация на ГД,
  комментарий результата, причина отмены, подтверждение контролем (должность, когда, кто,
  комментарий), слияние дублей (merged_into_id — мера не удаляется), автор; статус
  «confirmed» (Подтверждено);
- risk.action_risks.origin: file — связь из книги (повторная загрузка сверяет только их),
  manual — добавлена в сервисе;
- risk.action_legal_entities: юрлица мероприятия;
- risk.action_due_changes: история переносов срока с причиной (FR-A-05);
- risk.action_evidence: доказательства — файл (на диске под uuid, имя — только здесь)
  или ссылка (FR-A-01, решение 8);
- risk.risk_tasks: задачи владельцу риска («Переоценить риск», FR-A-07);
- risk.notifications: уведомления ленты (дайджест, напоминания, FR-A-09) с отметками
  доставки по каналам (deliveries) и прочтения;
- risk.notification_settings: настройки уведомлений контура (напоминание за N дней,
  день недели дайджеста);
- risk.risks.plan_gaps: нарушения правил зоны к плану мероприятий — флаг «Нет плана»
  (FR-A-04);
- change_log принимает entity 'risk_task', 'risk_notification'.

Downgrade удаляет добавленное; статус «Подтверждено» переводится в «Выполнено»,
слитые мероприятия остаются отдельными (связи с рисками у меры-приёмника сохраняются).

Revision ID: 0018
Revises: 0017
Create Date: 2026-10-17
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None

S = "risk"
ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference'"
)
NEW_ENTITIES = "'risk_task','risk_notification'"
OLD_STATUSES = "'unassigned', 'planned', 'in_progress', 'done', 'cancelled'"
NEW_STATUSES = "'unassigned', 'planned', 'in_progress', 'done', 'confirmed', 'cancelled'"


def _ts(name: str = "created_at") -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False)


def _contour(table: str, *, primary_key: bool = False) -> sa.Column:
    return sa.Column(
        "contour",
        sa.String(20),
        sa.ForeignKey("contours.code", name=f"fk_{table}_contour_contours"),
        nullable=False,
        primary_key=primary_key,
    )


def _user(table: str, name: str) -> sa.Column:
    return sa.Column(name, sa.Uuid(), sa.ForeignKey("users.id", name=f"fk_{table}_{name}_users"))


def _action_fk(table: str) -> sa.Column:
    return sa.Column(
        "action_id",
        sa.Integer(),
        sa.ForeignKey(f"{S}.actions.id", ondelete="CASCADE", name=f"fk_{table}_action_id_actions"),
        nullable=False,
    )


def _json(name: str, default: str) -> sa.Column:
    return sa.Column(name, JSONB(), server_default=sa.text(f"'{default}'::jsonb"), nullable=False)


def upgrade() -> None:
    # ---------- мероприятия ----------
    a = "actions"
    op.add_column(a, sa.Column("effect", sa.String(20)), schema=S)
    op.add_column(a, sa.Column("responsible_position_key", sa.String(500)), schema=S)
    op.add_column(a, _json("co_executor_keys", "[]"), schema=S)
    op.add_column(a, sa.Column("due_plan", sa.Date()), schema=S)
    op.add_column(a, sa.Column("due_fact", sa.Date()), schema=S)
    op.add_column(a, sa.Column("budget", sa.Numeric(18, 2)), schema=S)
    op.add_column(
        a,
        sa.Column("escalation", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        schema=S,
    )
    op.add_column(a, sa.Column("result_comment", sa.Text()), schema=S)
    op.add_column(a, sa.Column("cancel_reason", sa.Text()), schema=S)
    op.add_column(a, sa.Column("confirmed_position_key", sa.String(500)), schema=S)
    op.add_column(a, sa.Column("confirmed_at", sa.DateTime(timezone=True)), schema=S)
    op.add_column(a, _user(a, "confirmed_by"), schema=S)
    op.add_column(a, sa.Column("confirm_comment", sa.Text()), schema=S)
    op.add_column(
        a,
        sa.Column(
            "merged_into_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.actions.id", ondelete="SET NULL", name="fk_actions_merged_into_id_actions"
            ),
        ),
        schema=S,
    )
    op.add_column(a, sa.Column("merged_at", sa.DateTime(timezone=True)), schema=S)
    op.add_column(a, _user(a, "created_by"), schema=S)
    op.drop_constraint(op.f("ck_actions_status"), a, type_="check", schema=S)
    op.create_check_constraint(
        op.f("ck_actions_status"), a, f"status IN ({NEW_STATUSES})", schema=S
    )
    op.create_check_constraint(
        op.f("ck_actions_effect"),
        a,
        "effect IN ('probability', 'consequence', 'both')",
        schema=S,
    )
    op.create_check_constraint(op.f("ck_actions_budget"), a, "budget >= 0", schema=S)
    op.create_check_constraint(
        op.f("ck_actions_not_self_merged"), a, "merged_into_id <> id", schema=S
    )
    op.create_index("ix_risk_actions_contour_status", a, ["contour", "status"], schema=S)
    op.create_index(
        "ix_risk_actions_contour_responsible",
        a,
        ["contour", "responsible_position_key"],
        schema=S,
    )

    op.add_column(
        "action_risks",
        sa.Column("origin", sa.String(10), server_default=sa.text("'file'"), nullable=False),
        schema=S,
    )
    op.create_check_constraint(
        op.f("ck_action_risks_origin"), "action_risks", "origin IN ('file', 'manual')", schema=S
    )
    op.create_index("ix_risk_action_risks_risk_id", "action_risks", ["risk_id"], schema=S)

    t = "action_legal_entities"
    op.create_table(
        t,
        sa.Column(
            "action_id",
            sa.Integer(),
            sa.ForeignKey(f"{S}.actions.id", ondelete="CASCADE", name=f"fk_{t}_action_id_actions"),
            primary_key=True,
        ),
        sa.Column(
            "legal_entity_id",
            sa.Integer(),
            sa.ForeignKey(
                f"{S}.legal_entities.id",
                ondelete="CASCADE",
                name=f"fk_{t}_legal_entity_id_legal_entities",
            ),
            primary_key=True,
        ),
        _contour(t),
        sa.PrimaryKeyConstraint("action_id", "legal_entity_id", name=f"pk_{t}"),
        schema=S,
    )
    op.create_index(f"ix_risk_{t}_contour", t, ["contour"], schema=S)

    t = "action_due_changes"
    op.create_table(
        t,
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour(t),
        _action_fk(t),
        sa.Column("old_due", sa.Date()),
        sa.Column("new_due", sa.Date(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        _user(t, "changed_by"),
        _ts("changed_at"),
        sa.PrimaryKeyConstraint("id", name=f"pk_{t}"),
        schema=S,
    )
    op.create_index(f"ix_risk_{t}_action_id", t, ["action_id"], schema=S)

    t = "action_evidence"
    op.create_table(
        t,
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour(t),
        _action_fk(t),
        sa.Column("kind", sa.String(10), nullable=False),
        sa.Column("file_name", sa.String(255)),
        sa.Column("content_type", sa.String(100)),
        sa.Column("size_bytes", sa.Integer()),
        sa.Column("storage_key", sa.String(64)),
        sa.Column("sha256", sa.String(64)),
        sa.Column("url", sa.Text()),
        sa.Column("title", sa.String(300)),
        _user(t, "uploaded_by"),
        _ts("uploaded_at"),
        sa.PrimaryKeyConstraint("id", name=f"pk_{t}"),
        sa.UniqueConstraint("storage_key", name=f"uq_{t}_storage_key"),
        sa.CheckConstraint("kind IN ('file', 'link')", name=op.f(f"ck_{t}_kind")),
        sa.CheckConstraint(
            "(kind = 'file' AND storage_key IS NOT NULL AND file_name IS NOT NULL) "
            "OR (kind = 'link' AND url IS NOT NULL)",
            name=op.f(f"ck_{t}_payload"),
        ),
        schema=S,
    )
    op.create_index(f"ix_risk_{t}_action_id", t, ["action_id"], schema=S)

    # ---------- задачи владельцу риска ----------
    t = "risk_tasks"
    op.create_table(
        t,
        sa.Column("id", sa.Integer(), primary_key=True),
        _contour(t),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column(
            "risk_id",
            sa.Integer(),
            sa.ForeignKey(f"{S}.risks.id", ondelete="CASCADE", name=f"fk_{t}_risk_id_risks"),
            nullable=False,
        ),
        sa.Column("position_key", sa.String(500)),
        sa.Column("status", sa.String(20), server_default=sa.text("'open'"), nullable=False),
        sa.Column("note", sa.Text()),
        _ts(),
        sa.Column("closed_at", sa.DateTime(timezone=True)),
        _user(t, "closed_by"),
        sa.PrimaryKeyConstraint("id", name=f"pk_{t}"),
        sa.CheckConstraint("kind IN ('reassess')", name=op.f(f"ck_{t}_kind")),
        sa.CheckConstraint("status IN ('open', 'done', 'cancelled')", name=op.f(f"ck_{t}_status")),
        schema=S,
    )
    op.create_index(f"ix_risk_{t}_contour_status", t, ["contour", "status"], schema=S)
    op.create_index(
        f"uq_{t}_open",
        t,
        ["risk_id", "kind"],
        unique=True,
        schema=S,
        postgresql_where=sa.text("status = 'open'"),
    )

    # ---------- уведомления ----------
    t = "notifications"
    op.create_table(
        t,
        sa.Column("id", sa.BigInteger(), primary_key=True),
        _contour(t),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("dedup_key", sa.String(200), nullable=False),
        sa.Column("position_key", sa.String(500)),
        sa.Column("title", sa.String(300), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        _json("payload", "{}"),
        _json("deliveries", "{}"),
        _ts(),
        _ts("updated_at"),
        sa.Column("read_at", sa.DateTime(timezone=True)),
        _user(t, "read_by"),
        sa.PrimaryKeyConstraint("id", name=f"pk_{t}"),
        sa.UniqueConstraint("contour", "dedup_key", name=f"uq_{t}_contour_dedup_key"),
        sa.CheckConstraint("kind IN ('digest', 'reminder')", name=op.f(f"ck_{t}_kind")),
        schema=S,
    )
    op.create_index(f"ix_risk_{t}_contour_created", t, ["contour", "created_at"], schema=S)

    t = "notification_settings"
    op.create_table(
        t,
        _contour(t, primary_key=True),
        sa.Column("reminder_days", sa.SmallInteger(), server_default=sa.text("7"), nullable=False),
        sa.Column("digest_weekday", sa.SmallInteger(), server_default=sa.text("1"), nullable=False),
        _ts("updated_at"),
        _user(t, "updated_by"),
        sa.PrimaryKeyConstraint("contour", name=f"pk_{t}"),
        sa.CheckConstraint("reminder_days BETWEEN 1 AND 60", name=op.f(f"ck_{t}_reminder_days")),
        sa.CheckConstraint("digest_weekday BETWEEN 1 AND 7", name=op.f(f"ck_{t}_digest_weekday")),
        schema=S,
    )

    # ---------- флаг «Нет плана» ----------
    op.add_column("risks", _json("plan_gaps", "[]"), schema=S)

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )
    op.drop_column("risks", "plan_gaps", schema=S)
    for table in (
        "notification_settings",
        "notifications",
        "risk_tasks",
        "action_evidence",
        "action_due_changes",
        "action_legal_entities",
    ):
        op.drop_table(table, schema=S)

    op.drop_index("ix_risk_action_risks_risk_id", "action_risks", schema=S)
    op.drop_constraint(op.f("ck_action_risks_origin"), "action_risks", type_="check", schema=S)
    op.drop_column("action_risks", "origin", schema=S)

    a = "actions"
    op.execute(f"UPDATE {S}.{a} SET status = 'done' WHERE status = 'confirmed'")
    op.drop_index("ix_risk_actions_contour_responsible", a, schema=S)
    op.drop_index("ix_risk_actions_contour_status", a, schema=S)
    for name in ("not_self_merged", "budget", "effect", "status"):
        op.drop_constraint(op.f(f"ck_actions_{name}"), a, type_="check", schema=S)
    op.create_check_constraint(
        op.f("ck_actions_status"), a, f"status IN ({OLD_STATUSES})", schema=S
    )
    for col in (
        "created_by",
        "merged_at",
        "merged_into_id",
        "confirm_comment",
        "confirmed_by",
        "confirmed_at",
        "confirmed_position_key",
        "cancel_reason",
        "result_comment",
        "escalation",
        "budget",
        "due_fact",
        "due_plan",
        "co_executor_keys",
        "responsible_position_key",
        "effect",
    ):
        op.drop_column(a, col, schema=S)
