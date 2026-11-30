"""teacherless mode per group
Revision ID: 0005
Revises: 0004
"""
from alembic import op
import sqlalchemy as sa

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    # Default saqlanadi: PostgreSQL va SQLite ikkalasida ham portable.
    # Modeldagi default ham yangi guruhlarni False holatda yaratadi.
    op.add_column("groups", sa.Column("teacherless_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))


def downgrade():
    op.drop_column("groups", "teacherless_enabled")
