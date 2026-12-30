"""Persist manually confirmed loaded material.

Revision ID: 20261105_0048
Revises: 20261105_0047
"""

import sqlalchemy as sa
from alembic import op

revision = "20261105_0048"
down_revision = "20261105_0047"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("printer_capabilities", sa.Column("loaded_material_type", sa.Text(), nullable=True))
    op.add_column("printer_capabilities", sa.Column("loaded_material_color", sa.Text(), nullable=True))


def downgrade() -> None:
    op.drop_column("printer_capabilities", "loaded_material_color")
    op.drop_column("printer_capabilities", "loaded_material_type")
