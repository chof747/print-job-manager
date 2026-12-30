"""Persist job manual scheduling directive.

Revision ID: 20261105_0049
Revises: 20261105_0048
"""

import sqlalchemy as sa
from alembic import op

revision = "20261105_0049"
down_revision = "20261105_0048"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("job_scheduling", sa.Column("manual_directive", sa.String(32), nullable=True))


def downgrade() -> None:
    op.drop_column("job_scheduling", "manual_directive")
