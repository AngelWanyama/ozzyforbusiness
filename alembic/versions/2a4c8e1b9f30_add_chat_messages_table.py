"""Add chat_messages table so Ozzy has conversation memory across turns

Revision ID: 2a4c8e1b9f30
Revises: 03153a87b25f
Create Date: 2026-11-26 10:00:00.000000

Volume 2 (Conversation Principles) requires recent conversation context on every turn, and
Volume 15 (Learning & Memory) requires all memory to be scoped to business_id. This table is
the storage side of that: one row per stored turn, read back as the recent-turns window fed to
the model call.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID


# revision identifiers, used by Alembic.
revision: str = '2a4c8e1b9f30'
down_revision: Union[str, Sequence[str], None] = '03153a87b25f'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        'chat_messages',
        sa.Column('id', UUID(as_uuid=True), primary_key=True),
        sa.Column('business_id', UUID(as_uuid=True), nullable=False),
        sa.Column('user_id', UUID(as_uuid=True), nullable=False),
        sa.Column('role', sa.String(), nullable=False),
        sa.Column('text', sa.Text(), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
    )
    op.create_index('ix_chat_messages_business_id', 'chat_messages', ['business_id'])
    op.create_index('ix_chat_messages_user_id', 'chat_messages', ['user_id'])
    op.create_index('ix_chat_messages_created_at', 'chat_messages', ['created_at'])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('ix_chat_messages_created_at', table_name='chat_messages')
    op.drop_index('ix_chat_messages_user_id', table_name='chat_messages')
    op.drop_index('ix_chat_messages_business_id', table_name='chat_messages')
    op.drop_table('chat_messages')
