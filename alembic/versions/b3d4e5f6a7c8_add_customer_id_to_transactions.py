"""Add customer_id to transactions

A credit sale moves the customer's outstanding balance. Without a link back to that customer on
the transaction itself, correcting the entry (owner edit/delete, 2026-11-26) could not move the
balance with it and the debt would stand after the sale was removed.

Kept as a plain UUID column with an index, matching how business_id is stored on this table --
no FK constraint, so SQLite's table-rebuild batch mode has nothing to choke on.

Revision ID: b3d4e5f6a7c8
Revises: 2a4c8e1b9f30
Create Date: 2026-11-26
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID

revision: str = "b3d4e5f6a7c8"
down_revision: Union[str, Sequence[str], None] = "2a4c8e1b9f30"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("transactions") as batch:
        batch.add_column(sa.Column("customer_id", UUID(as_uuid=True), nullable=True))
    op.create_index("ix_transactions_customer_id", "transactions", ["customer_id"])


def downgrade() -> None:
    op.drop_index("ix_transactions_customer_id", table_name="transactions")
    with op.batch_alter_table("transactions") as batch:
        batch.drop_column("customer_id")
