"""grading: 5 ballik baho tizimiga o'tish
Revision ID: 0009
Revises: 0008
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
revision = '0009'
down_revision = '0008'
branch_labels = None
depends_on = None

_settings = sa.table('settings', sa.column('key', sa.String), sa.column('value', sa.JSON().with_variant(JSONB(), 'postgresql')))


def _set_scale(scale: str) -> None:
    conn = op.get_bind()
    row = conn.execute(sa.select(_settings.c.value).where(_settings.c.key == 'grading')).first()
    if row is None:
        return  # saqlangan sozlama yo'q — kod default'i (5) ishlaydi
    value = dict(row[0] or {})
    value['scale'] = scale
    conn.execute(_settings.update().where(_settings.c.key == 'grading').values(value=value))


def upgrade():
    _set_scale('5')


def downgrade():
    _set_scale('100')
