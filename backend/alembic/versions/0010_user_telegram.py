"""student telegram link
Revision ID: 0010
Revises: 0009
"""
from alembic import op
import sqlalchemy as sa
revision = '0010'
down_revision = '0009'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('users', sa.Column('telegram_id', sa.String(length=32), nullable=True))
    op.add_column('users', sa.Column('telegram_username', sa.String(length=64), nullable=True))
    op.create_index('ix_users_telegram_id', 'users', ['telegram_id'], unique=True)

def downgrade():
    op.drop_index('ix_users_telegram_id', table_name='users')
    op.drop_column('users', 'telegram_username')
    op.drop_column('users', 'telegram_id')
