"""archive old sessions on retake instead of deleting
Revision ID: 0015
Revises: 0014
"""
from alembic import op
import sqlalchemy as sa
revision = '0015'
down_revision = '0014'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('exam_sessions', sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True))
    op.create_index('ix_exam_sessions_archived_at', 'exam_sessions', ['archived_at'])

def downgrade():
    op.drop_index('ix_exam_sessions_archived_at', table_name='exam_sessions')
    op.drop_column('exam_sessions', 'archived_at')
