"""student plain password for credentials export
Revision ID: 0008
Revises: 0007
"""
from alembic import op
import sqlalchemy as sa
revision = '0008'
down_revision = '0007'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('users', sa.Column('plain_password', sa.String(length=64), nullable=True))

def downgrade():
    op.drop_column('users', 'plain_password')
