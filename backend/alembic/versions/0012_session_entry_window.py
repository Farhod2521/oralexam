"""per-session entry window end (bulk retake)
Revision ID: 0012
Revises: 0011
"""
from alembic import op
import sqlalchemy as sa
revision = '0012'
down_revision = '0011'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('exam_sessions', sa.Column('entry_closes_at', sa.DateTime(timezone=True), nullable=True))

def downgrade():
    op.drop_column('exam_sessions', 'entry_closes_at')
