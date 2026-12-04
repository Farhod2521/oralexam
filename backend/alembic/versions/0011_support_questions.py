"""support questions
Revision ID: 0011
Revises: 0010
"""
from alembic import op
import sqlalchemy as sa
revision = '0011'
down_revision = '0010'
branch_labels = None
depends_on = None

def upgrade():
    op.create_table(
        'support_questions',
        sa.Column('id', sa.Integer(), primary_key=True, autoincrement=True),
        sa.Column('student_id', sa.Uuid(), sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('answer', sa.Text(), nullable=True),
        sa.Column('answered_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('answer_seen', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index('ix_support_questions_student_id', 'support_questions', ['student_id'])
    op.create_index('ix_support_questions_created_at', 'support_questions', ['created_at'])

def downgrade():
    op.drop_index('ix_support_questions_created_at', table_name='support_questions')
    op.drop_index('ix_support_questions_student_id', table_name='support_questions')
    op.drop_table('support_questions')
