import uuid
from datetime import datetime
from sqlalchemy import Column, String, Text, DateTime
from sqlalchemy.dialects.postgresql import UUID
from app.core.database import Base


class ChatMessage(Base):
    """One stored turn of a conversation between an entrepreneur and Ozzy.

    Volume 2 (Conversation Principles, Technical Requirements) requires conversation context --
    recent messages, the active pending transaction and the business profile -- to be available
    to the AI layer on *every* turn, not just the current message in isolation. Volume 15
    (Learning & Memory) requires all memory to be scoped to business_id and never mixed across
    businesses, and requires a Worker's conversation context to mirror their permission scope.
    Every read of this table therefore filters on both business_id and user_id: the business
    scope is Volume 15's hard boundary, the user scope keeps one person's conversation from
    leaking into a colleague's.

    Only plain conversational text is stored here (what the entrepreneur typed and what Ozzy
    replied). Long-term business facts stay in the structured tables (profile, items,
    transactions), per Volume 15's Technical Requirements.
    """

    __tablename__ = "chat_messages"

    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    business_id = Column(UUID(as_uuid=True), nullable=False, index=True)
    user_id = Column(UUID(as_uuid=True), nullable=False, index=True)
    role = Column(String, nullable=False)  # "user" | "assistant"
    text = Column(Text, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False, index=True)
