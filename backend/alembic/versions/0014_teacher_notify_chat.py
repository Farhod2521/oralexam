"""teacher Telegram chat for notifications
Revision ID: 0014
Revises: 0013
"""
from alembic import op
import sqlalchemy as sa
revision = '0014'
down_revision = '0013'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('users', sa.Column('notify_chat_id', sa.String(32), nullable=True))

def downgrade():
    op.drop_column('users', 'notify_chat_id')
