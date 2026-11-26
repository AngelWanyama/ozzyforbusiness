from pydantic import BaseModel, ConfigDict
from uuid import UUID
from datetime import datetime
from typing import Optional, List
from decimal import Decimal
from app.models.transaction import TransactionType

class TransactionBase(BaseModel):
    type: TransactionType
    amount: Decimal
    currency: str = "UGX"
    item_id: Optional[UUID] = None
    description: Optional[str] = None
    category: Optional[str] = None
    quantity: Decimal = 1.0
    transaction_date: Optional[datetime] = None

class TransactionCreate(TransactionBase):
    pass

class TransactionUpdate(BaseModel):
    """What the owner may change about an entry she already recorded. Every field optional, only
    the ones sent are applied. `type` is accepted only so a request that tries to change it can be
    refused with a plain answer -- a sale cannot become an expense, that is a delete plus a new
    entry (owner's rule, 2026-11-26)."""
    type: Optional[TransactionType] = None
    amount: Optional[Decimal] = None
    quantity: Optional[Decimal] = None
    description: Optional[str] = None
    category: Optional[str] = None
    transaction_date: Optional[datetime] = None
    item_id: Optional[UUID] = None
    customer_id: Optional[UUID] = None

class Transaction(TransactionBase):
    id: UUID
    user_id: UUID
    customer_id: Optional[UUID] = None
    transaction_date: datetime

    model_config = ConfigDict(from_attributes=True)

class TransactionHistory(BaseModel):
    total: int
    items: List[Transaction]

class SummaryReport(BaseModel):
    total_sales: Decimal
    total_expenses: Decimal
    cost_of_goods_sold: Decimal = Decimal(0)
    net_profit: Decimal
    # False if any sold item in this period has no buying price on file -- net_profit is then a
    # known lower-bound estimate, never silently presented as exact. See app/services/financials.py.
    cogs_known_complete: bool = True
    currency: str = "UGX"
