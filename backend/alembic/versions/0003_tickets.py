"""tickets — oraliq nazorat biletlari; exam_sessions.ticket_id

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-30 12:00:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'tickets',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('group_id', sa.Uuid(), nullable=True),
        sa.Column('number', sa.Integer(), nullable=False),
        sa.Column('questions', sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql'), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['group_id'], ['groups.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_tickets_group_id'), 'tickets', ['group_id'], unique=False)
    with op.batch_alter_table('exam_sessions') as b:
        b.add_column(sa.Column('ticket_id', sa.Uuid(), nullable=True))
        b.add_column(sa.Column('ticket_chosen_at', sa.DateTime(timezone=True), nullable=True))
        b.create_index('ix_exam_sessions_ticket_id', ['ticket_id'], unique=False)
        b.create_foreign_key('fk_exam_sessions_ticket_id', 'tickets', ['ticket_id'], ['id'], ondelete='SET NULL')


def downgrade() -> None:
    with op.batch_alter_table('exam_sessions') as b:
        b.drop_constraint('fk_exam_sessions_ticket_id', type_='foreignkey')
        b.drop_index('ix_exam_sessions_ticket_id')
        b.drop_column('ticket_chosen_at')
        b.drop_column('ticket_id')
    op.drop_index(op.f('ix_tickets_group_id'), table_name='tickets')
    op.drop_table('tickets')
