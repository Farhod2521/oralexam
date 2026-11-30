"""retake request on exam sessions
Revision ID: 0004
Revises: 0003
"""
from alembic import op
import sqlalchemy as sa
revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('exam_sessions', sa.Column('retake_requested_at', sa.DateTime(timezone=True), nullable=True))
    op.add_column('exam_sessions', sa.Column('retake_note', sa.Text(), nullable=True))

def downgrade():
    op.drop_column('exam_sessions', 'retake_note')
    op.drop_column('exam_sessions', 'retake_requested_at')
