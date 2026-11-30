"""teacherless window per group
Revision ID: 0006
Revises: 0005
"""
from alembic import op
import sqlalchemy as sa
revision = '0006'
down_revision = '0005'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('groups', sa.Column('teacherless_start_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('groups', sa.Column('teacherless_end_at', sa.DateTime(timezone=True), nullable=True))

def downgrade():
    op.drop_column('groups', 'teacherless_end_at')
    op.drop_column('groups', 'teacherless_start_at')
