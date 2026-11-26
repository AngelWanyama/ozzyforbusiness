"""Short-term conversation memory for Ozzy's chat.

Volume 2 (Conversation Principles, Technical Requirements): "Conversation context (recent
messages, active pending transaction, business profile) must be available to the AI layer on
every turn, not just the current message in isolation." Volume 14 (Natural Language
Understanding, AI Behaviour Rules) says the same thing from the comprehension side: recent
conversation context is used to resolve ambiguity before asking the entrepreneur anything.
Volume 15 (Learning & Memory) sets the boundaries: memory is scoped to business_id, never
mixed across businesses, and a Worker's conversation context mirrors their permission scope.

The window itself is a judgement call, because no Volume names a number. Chosen here:
the last HISTORY_MAX_MESSAGES stored turns, and only those from the last
HISTORY_MAX_AGE_DAYS days. Ten turns is roughly five exchanges -- comfortably enough for
"make it 3 instead" or "same customer as before" to resolve against the previous preview,
without letting a stale conversation from last month steer today's message. The seven-day
bound is Volume 15/17's own one-week limit for what a Worker's context may surface.

No summarising: Volume 15 explicitly says business-scoped memory belongs in structured
business data rather than "raw conversation history alone", and defines no summarisation of
older turns. Long-term facts already live in the profile/product/transaction tables and reach
the model through the system prompt's business-context blocks, so old chat turns are simply
left behind rather than compressed into a summary.
"""
import logging
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.chat_message import ChatMessage
from app.models.user import User

logger = logging.getLogger(__name__)

# How many stored turns (user + Ozzy messages) are fed back to the model, and how far back.
HISTORY_MAX_MESSAGES = 10
HISTORY_MAX_AGE_DAYS = 7


async def record_message(db: AsyncSession, user: User, role: str, text: str) -> None:
    """Store one turn. Never raises: a memory write failing must not cost the entrepreneur
    the message they actually sent, so the failure is logged and the chat carries on."""
    if not text or not text.strip():
        return
    try:
        db.add(ChatMessage(
            business_id=user.business_id or user.id,
            user_id=user.id,
            role=role,
            text=text,
        ))
        await db.commit()
    except Exception:
        logger.exception("Could not store chat message (role=%s) for user %s", role, user.id)
        await db.rollback()


async def recent_history(
    db: AsyncSession,
    user: User,
    current_turn_text: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """The recent-turns window, oldest first, in the shape the model call expects.

    `current_turn_text` is the message being answered right now. It is already stored (it is
    saved before the AI call so it survives an AI failure), so the newest row matching it is
    dropped here and re-sent by the caller as the final user message instead of appearing
    twice.
    """
    business_id = user.business_id or user.id
    since = datetime.utcnow() - timedelta(days=HISTORY_MAX_AGE_DAYS)
    try:
        stmt = (
            select(ChatMessage)
            .where(
                ChatMessage.business_id == business_id,
                ChatMessage.user_id == user.id,
                ChatMessage.created_at >= since,
            )
            .order_by(ChatMessage.created_at.desc())
            .limit(HISTORY_MAX_MESSAGES + 1)
        )
        rows = list((await db.execute(stmt)).scalars().all())
    except Exception:
        logger.exception("Could not read chat history for user %s", user.id)
        return []

    rows.reverse()
    if (
        current_turn_text is not None
        and rows
        and rows[-1].role == "user"
        and (rows[-1].text or "").strip() == current_turn_text.strip()
    ):
        rows = rows[:-1]

    return [{"role": r.role, "content": r.text} for r in rows][-HISTORY_MAX_MESSAGES:]
