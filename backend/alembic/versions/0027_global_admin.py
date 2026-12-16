"""Администратор сервиса и управление пользователями (спринт 32, ADR-22).

- users.is_admin — администратор сервиса: все контуры, полные права, управление
  пользователями; строк в user_contour_roles у него нет.
- users.session_version — счётчик сессий: растёт при сбросе и смене пароля и при
  отключении; токен с другим значением (claim sv) отклоняется.
- Логин уникален без учёта регистра: уникальный индекс по lower(login). Если логины уже
  совпадают без учёта регистра — миграция останавливается с числом таких логинов (сами
  логины в сообщение не пишутся); их нужно переименовать и повторить миграцию.
- Данные: is_admin = true у всех, у кого роль admin хотя бы в одном контуре; их строки
  удаляются из user_contour_roles; роль в контуре — только calc_user / viewer.
- change_log принимает entity 'user' (поле и роль/флаг; ФИО и пароль не пишутся).

Downgrade: строки admin во всех контурах для is_admin, удаление записей change_log
сущности user, индекса lower(login), столбцов и возврат CHECK.

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-04
"""

import sqlalchemy as sa

from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None

ENTITIES = (
    "'position','driver','setting','process_maturity','it_system','process_it',"
    "'risk','risk_assessment','risk_action','risk_methodology','risk_import',"
    "'risk_snapshot','risk_committee','risk_checklist','risk_grade_rule','risk_question',"
    "'risk_export','risk_linking','risk_assignment','risk_reference','risk_task',"
    "'risk_notification','process','legal_position','jd_template','branding'"
)
NEW_ENTITIES = "'user'"
DUPLICATES = (
    "SELECT count(*) FROM (SELECT lower(login) FROM users GROUP BY 1 HAVING count(*) > 1) d"
)


def upgrade() -> None:
    # до любых изменений: уникальный индекс lower(login) не создастся при совпадениях
    duplicates = op.get_bind().scalar(sa.text(DUPLICATES))
    if duplicates:
        raise RuntimeError(
            f"Миграция 0027 остановлена: логинов, совпадающих без учёта регистра, — "
            f"{duplicates}. Переименуйте учётные записи и повторите миграцию"
        )
    op.add_column(
        "users",
        sa.Column("is_admin", sa.Boolean(), server_default=sa.text("false"), nullable=False),
    )
    op.add_column(
        "users",
        sa.Column("session_version", sa.Integer(), server_default=sa.text("0"), nullable=False),
    )
    op.create_index("uq_users_login_lower", "users", [sa.text("lower(login)")], unique=True)
    op.execute(
        "UPDATE users SET is_admin = true WHERE id IN "
        "(SELECT user_id FROM user_contour_roles WHERE role = 'admin')"
    )
    # у администратора сервиса строк ролей нет: удаляются и его роли calc_user / viewer
    op.execute(
        "DELETE FROM user_contour_roles WHERE role = 'admin' "
        "OR user_id IN (SELECT id FROM users WHERE is_admin)"
    )
    op.drop_constraint(op.f("ck_user_contour_roles_role"), "user_contour_roles", type_="check")
    op.create_check_constraint(
        op.f("ck_user_contour_roles_role"), "user_contour_roles", "role IN ('calc_user','viewer')"
    )

    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES},{NEW_ENTITIES})"
    )


def downgrade() -> None:
    op.execute(f"DELETE FROM change_log WHERE entity IN ({NEW_ENTITIES})")  # noqa: S608
    op.drop_constraint(op.f("ck_change_log_entity"), "change_log", type_="check")
    op.create_check_constraint(
        op.f("ck_change_log_entity"), "change_log", f"entity IN ({ENTITIES})"
    )

    op.drop_constraint(op.f("ck_user_contour_roles_role"), "user_contour_roles", type_="check")
    op.create_check_constraint(
        op.f("ck_user_contour_roles_role"),
        "user_contour_roles",
        "role IN ('admin','calc_user','viewer')",
    )
    op.execute(
        "INSERT INTO user_contour_roles (user_id, contour, role) "
        "SELECT u.id, c.code, 'admin' FROM users u CROSS JOIN contours c WHERE u.is_admin "
        "ON CONFLICT (user_id, contour) DO UPDATE SET role = 'admin'"
    )
    op.drop_index("uq_users_login_lower", table_name="users")
    op.drop_column("users", "session_version")
    op.drop_column("users", "is_admin")
