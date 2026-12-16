"""Контуры «Застройщик» / «Управляющая компания» (ADR-08): contours, user_contour_roles,
колонка contour в доменных таблицах, составные бизнес-ключи.

Существующие данные и роли пользователей переносятся в контур developer.
org_rows, fm_rows, fm_row_processes, calc_results принадлежат контуру через родителя
(загрузку / версию) и собственной колонки не получают.

Revision ID: 0007
Revises: 0006
Create Date: 2026-09-29
"""

import sqlalchemy as sa

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

CONTOUR_TABLES = (
    "business_units",
    "subdivisions",
    "positions",
    "drivers",
    "settings",
    "change_log",
    "org_imports",
    "fm_imports",
    "requests",
    "calc_versions",
    "process_imports",
    "processes",
)
# (имя, таблица, колонки) — индексы под фильтр по контуру
INDEXES = (
    ("ix_subdivisions_contour", "subdivisions", ["contour"]),
    ("ix_change_log_contour_ts", "change_log", ["contour", "ts"]),
    ("ix_org_imports_contour_id", "org_imports", ["contour", "id"]),
    ("ix_fm_imports_contour_id", "fm_imports", ["contour", "id"]),
    ("ix_process_imports_contour_id", "process_imports", ["contour", "id"]),
    ("ix_requests_contour_request_date", "requests", ["contour", "request_date"]),
    ("ix_calc_versions_contour", "calc_versions", ["contour"]),
    ("ix_processes_contour_sort", "processes", ["contour", "sort"]),
)


def upgrade() -> None:
    contours = op.create_table(
        "contours",
        sa.Column("code", sa.String(20), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("sort", sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint("code", name=op.f("pk_contours")),
    )
    op.bulk_insert(
        contours,
        [
            {"code": "developer", "name": "Застройщик", "sort": 1},
            {"code": "mc", "name": "Управляющая компания", "sort": 2},
        ],
    )

    # роли по контурам; прежняя users.role -> роль в контуре developer
    op.create_table(
        "user_contour_roles",
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("contour", sa.String(20), nullable=False),
        sa.Column("role", sa.String(20), nullable=False),
        sa.PrimaryKeyConstraint("user_id", "contour", name=op.f("pk_user_contour_roles")),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_user_contour_roles_user_id_users"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["contour"],
            ["contours.code"],
            name=op.f("fk_user_contour_roles_contour_contours"),
        ),
        sa.CheckConstraint(
            "role IN ('admin','calc_user','viewer')", name=op.f("ck_user_contour_roles_role")
        ),
    )
    op.execute(
        "INSERT INTO user_contour_roles (user_id, contour, role) "
        "SELECT id, 'developer', role FROM users"
    )
    op.drop_column("users", "role")  # единственный источник роли — user_contour_roles

    for table in CONTOUR_TABLES:
        op.add_column(
            table,
            sa.Column(
                "contour",
                sa.String(20),
                server_default=sa.text("'developer'"),
                nullable=False,
            ),
        )
        op.create_foreign_key(
            op.f(f"fk_{table}_contour_contours"), table, "contours", ["contour"], ["code"]
        )
        # default нужен только для переноса существующих строк: дальше контур задаёт код
        op.alter_column(table, "contour", server_default=None)

    # бизнес-ключи — составные с контуром
    op.drop_constraint("uq_business_units_name", "business_units", type_="unique")
    op.create_unique_constraint(
        "uq_business_units_contour_name", "business_units", ["contour", "name"]
    )

    op.drop_constraint("fk_positions_driver_code_drivers", "positions", type_="foreignkey")
    op.drop_constraint("uq_positions_key", "positions", type_="unique")
    op.create_unique_constraint("uq_positions_contour_key", "positions", ["contour", "key"])

    op.drop_constraint("pk_drivers", "drivers", type_="primary")
    op.create_primary_key("pk_drivers", "drivers", ["contour", "code"])
    # составной FK: драйвер должности — только из своего контура
    op.create_foreign_key(
        "fk_positions_contour_driver_code_drivers",
        "positions",
        "drivers",
        ["contour", "driver_code"],
        ["contour", "code"],
    )

    op.drop_constraint("pk_settings", "settings", type_="primary")
    op.create_primary_key("pk_settings", "settings", ["contour", "code"])

    op.drop_constraint("pk_processes", "processes", type_="primary")
    op.create_primary_key("pk_processes", "processes", ["contour", "number"])
    op.drop_index("ix_processes_sort", table_name="processes")

    op.drop_constraint("uq_requests_number", "requests", type_="unique")
    op.create_unique_constraint("uq_requests_contour_number", "requests", ["contour", "number"])

    for name, table, cols in INDEXES:
        op.create_index(name, table, cols)


def downgrade() -> None:
    # Одноконтурная схема не вмещает данные УК (ключи пересекутся): не удаляем их молча.
    checks = " OR ".join(
        f"EXISTS (SELECT 1 FROM {t} WHERE contour <> 'developer')"  # noqa: S608
        for t in CONTOUR_TABLES
    )
    op.execute(
        "DO $$ BEGIN "
        f"IF {checks} THEN "
        "RAISE EXCEPTION 'Есть данные контура, отличного от developer: откат 0007 невозможен'; "
        "END IF; END $$"
    )

    for name, table, _ in INDEXES:
        op.drop_index(name, table_name=table)

    op.drop_constraint("uq_requests_contour_number", "requests", type_="unique")
    op.create_unique_constraint("uq_requests_number", "requests", ["number"])

    op.create_index("ix_processes_sort", "processes", ["sort"])
    op.drop_constraint("pk_processes", "processes", type_="primary")
    op.create_primary_key("pk_processes", "processes", ["number"])

    op.drop_constraint("pk_settings", "settings", type_="primary")
    op.create_primary_key("pk_settings", "settings", ["code"])

    op.drop_constraint("fk_positions_contour_driver_code_drivers", "positions", type_="foreignkey")
    op.drop_constraint("pk_drivers", "drivers", type_="primary")
    op.create_primary_key("pk_drivers", "drivers", ["code"])

    op.drop_constraint("uq_positions_contour_key", "positions", type_="unique")
    op.create_unique_constraint("uq_positions_key", "positions", ["key"])
    op.create_foreign_key(
        "fk_positions_driver_code_drivers", "positions", "drivers", ["driver_code"], ["code"]
    )

    op.drop_constraint("uq_business_units_contour_name", "business_units", type_="unique")
    op.create_unique_constraint("uq_business_units_name", "business_units", ["name"])

    for table in CONTOUR_TABLES:
        op.drop_column(table, "contour")  # FK удаляется вместе с колонкой

    # роль из контура developer; у кого её нет — viewer и учётная запись отключается
    op.add_column("users", sa.Column("role", sa.String(20)))
    op.execute(
        "UPDATE users u SET role = r.role FROM user_contour_roles r "
        "WHERE r.user_id = u.id AND r.contour = 'developer'"
    )
    op.execute("UPDATE users SET role = 'viewer', is_active = false WHERE role IS NULL")
    op.alter_column("users", "role", nullable=False)
    op.create_check_constraint(
        op.f("ck_users_role"), "users", "role IN ('admin','calc_user','viewer')"
    )
    op.drop_table("user_contour_roles")
    op.drop_table("contours")
