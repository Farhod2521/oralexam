"""teacher toggle: hide grades from students
Revision ID: 0013
Revises: 0012
"""
from alembic import op
import sqlalchemy as sa
revision = '0013'
down_revision = '0012'
branch_labels = None
depends_on = None

def upgrade():
    op.add_column('users', sa.Column('grades_hidden', sa.Boolean(), nullable=False, server_default=sa.false()))

def downgrade():
    op.drop_column('users', 'grades_hidden')
