"""Persist manual printer availability.

Revision ID: 20261105_0047
Revises: 20261105_0046
"""

import sqlalchemy as sa
from alembic import op

revision = "20261105_0047"
down_revision = "20261105_0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "printer_capabilities",
        sa.Column("manual_availability", sa.String(20), nullable=False, server_default="unknown"),
    )


def downgrade() -> None:
    op.drop_column("printer_capabilities", "manual_availability")
