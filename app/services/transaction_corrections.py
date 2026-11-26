"""Correcting a recorded entry: the ripple, in one place.

Owner's rule (2026-11-26): the owner may edit or delete any entry she has recorded; Ozzy may
only on an explicit instruction, and always through propose -> confirm. Either way the
correction has to move everything the original entry moved -- stock, cost of goods, and a
customer's balance -- or profit keeps a figure for an entry that no longer exists, which is
worse than having no editing at all.

Shared by the REST endpoints (app/api/api_v1/endpoints/transactions.py) and the chat engine's
propose_edit_transaction / propose_delete_transaction commits, so both routes ripple identically.
"""
import logging
from decimal import Decimal
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.customer import Customer
from app.models.item import Item
from app.models.transaction import Transaction, TransactionType

logger = logging.getLogger(__name__)

# Everything the owner may change about an entry. `type` is deliberately absent: a sale cannot
# become an expense, that is a delete plus a new entry.
EDITABLE_FIELDS = ("amount", "quantity", "description", "category", "transaction_date", "item_id")

KIND_LABELS = {
    TransactionType.SALE: "sale",
    TransactionType.EXPENSE: "expense",
    TransactionType.INVENTORY_ADJUSTMENT: "restock",
}


class CorrectionError(ValueError):
    """A correction that cannot be applied as asked (bad product, bad date). Message is written
    to be shown to the owner as-is."""


def _dec(value: Any) -> Decimal:
    return Decimal(str(value))


async def get_item(db: AsyncSession, business_id, item_id) -> Optional[Item]:
    if item_id is None:
        return None
    stmt = select(Item).where(Item.id == item_id, Item.business_id == business_id)
    return (await db.execute(stmt)).scalars().first()


async def get_owned_transaction(db: AsyncSession, business_id, transaction_id) -> Optional[Transaction]:
    """Scoped to the caller's business -- anything outside it simply does not exist."""
    stmt = select(Transaction).where(
        Transaction.id == transaction_id, Transaction.business_id == business_id
    )
    return (await db.execute(stmt)).scalars().first()


def kind_label(transaction: Transaction) -> str:
    return KIND_LABELS.get(transaction.type, "entry")


def phrase(transaction: Transaction) -> str:
    """Short plain-language name for an entry, used in previews and confirmations. Only the
    label is capitalised -- the owner's own wording for the item is left exactly as recorded."""
    what = (transaction.description or "").strip()
    label = kind_label(transaction)
    label = label[0].upper() + label[1:]
    if not what:
        return label
    return f"{label} '{what}'"


def sale_cost_of_goods(item: Optional[Item], quantity: Decimal) -> Tuple[Decimal, bool]:
    """Cost of goods for a sale, from the item's buying_price -- same snapshot rule the commit
    path uses. Returns (cost, complete): a service has no cost of goods by definition, an item
    with no buying price on file (or no matched item at all) is honestly incomplete, never a
    silent zero."""
    if item is not None and item.is_service:
        return Decimal(0), True
    if item is None or item.buying_price is None:
        return Decimal(0), False
    return _dec(item.buying_price) * quantity, True


async def _shift_customer_balance(db: AsyncSession, transaction: Transaction, delta: Decimal) -> None:
    """Move what a customer owes with the correction. Only credit sales carry a customer, and
    only those ever moved the balance in the first place."""
    if transaction.customer_id is None or not delta:
        return
    stmt = select(Customer).where(
        Customer.id == transaction.customer_id, Customer.business_id == transaction.business_id
    )
    customer = (await db.execute(stmt)).scalars().first()
    if customer is None:
        return
    customer.outstanding_balance = max(Decimal(0), _dec(customer.outstanding_balance or 0) + delta)


def stock_after(transaction: Transaction, item: Optional[Item], changes: Dict[str, Any]) -> Optional[Decimal]:
    """The stock level this item will have once the edit is applied, or None if the entry never
    moved stock (an expense, a service, no linked item). Used for the before -> after preview
    without writing anything."""
    if item is None or item.is_service:
        return None
    current = _dec(item.stock_level or 0)
    if transaction.type == TransactionType.SALE:
        new_item_id = changes.get("item_id", transaction.item_id)
        if new_item_id != transaction.item_id:
            return None  # a different product's stock is what changes, not this one's
        new_qty = _dec(changes.get("quantity", transaction.quantity or 0))
        return current + _dec(transaction.quantity or 0) - new_qty
    if transaction.type == TransactionType.INVENTORY_ADJUSTMENT:
        new_qty = _dec(changes.get("quantity", transaction.quantity or 0))
        return current + new_qty - _dec(transaction.quantity or 0)
    return None


async def apply_edit(
    db: AsyncSession, business_id, transaction: Transaction, changes: Dict[str, Any]
) -> Transaction:
    """Apply the editable fields and move stock, cost of goods and any customer balance to match."""
    unknown = set(changes) - set(EDITABLE_FIELDS)
    if unknown:
        raise CorrectionError(f"These can't be changed: {', '.join(sorted(unknown))}.")

    if "amount" in changes and _dec(changes["amount"]) < 0:
        raise CorrectionError("The amount can't be negative.")
    if "quantity" in changes and _dec(changes["quantity"]) <= 0:
        raise CorrectionError("The quantity has to be more than zero.")

    new_item: Optional[Item] = None
    if "item_id" in changes and changes["item_id"] != transaction.item_id:
        new_item = await get_item(db, business_id, changes["item_id"])
        if new_item is None:
            raise CorrectionError("That product isn't in your catalog.")

    old_qty = _dec(transaction.quantity or 0)
    new_qty = _dec(changes.get("quantity", old_qty))
    old_amount = _dec(transaction.amount)
    new_amount = _dec(changes.get("amount", old_amount))

    if transaction.type == TransactionType.SALE:
        old_item = await get_item(db, business_id, transaction.item_id)
        if "item_id" in changes and changes["item_id"] != transaction.item_id:
            # Restore what the old product lost, take what the new one should have lost.
            if old_item is not None and not old_item.is_service:
                old_item.stock_level = _dec(old_item.stock_level or 0) + old_qty
            if new_item is not None and not new_item.is_service:
                new_item.stock_level = _dec(new_item.stock_level or 0) - new_qty
            cogs_item = new_item
        else:
            delta = old_qty - new_qty
            if old_item is not None and not old_item.is_service and delta:
                old_item.stock_level = _dec(old_item.stock_level or 0) + delta
            cogs_item = old_item
        # Re-snapshot cost of goods at the corrected quantity, honestly flagged if the product
        # has no buying price on file so the margin stays a known lower bound.
        transaction.cost_of_goods, transaction.cost_of_goods_complete = sale_cost_of_goods(cogs_item, new_qty)
        await _shift_customer_balance(db, transaction, new_amount - old_amount)

    elif transaction.type == TransactionType.INVENTORY_ADJUSTMENT:
        item = await get_item(db, business_id, transaction.item_id)
        if item is not None:
            item.stock_level = _dec(item.stock_level or 0) + new_qty - old_qty

    # An expense never touched stock or a customer balance, so there is nothing to ripple.

    for field in EDITABLE_FIELDS:
        if field in changes:
            setattr(transaction, field, changes[field])
    return transaction


async def delete_transaction(db: AsyncSession, transaction: Transaction) -> str:
    """Reverse everything the entry did, then remove it. Returns a plain-language description
    of what was removed (for the confirmation message)."""
    business_id = transaction.business_id
    described = phrase(transaction)
    qty = _dec(transaction.quantity or 0)

    if transaction.type == TransactionType.SALE:
        item = await get_item(db, business_id, transaction.item_id)
        if item is not None and not item.is_service:
            item.stock_level = _dec(item.stock_level or 0) + qty
        await _shift_customer_balance(db, transaction, -_dec(transaction.amount))
    elif transaction.type == TransactionType.INVENTORY_ADJUSTMENT:
        item = await get_item(db, business_id, transaction.item_id)
        if item is not None:
            item.stock_level = _dec(item.stock_level or 0) - qty

    await db.delete(transaction)
    return described


def describe_change(
    transaction: Transaction, changes: Dict[str, Any], currency: str,
    old_item_name: Optional[str] = None, new_item_name: Optional[str] = None,
    stock_from: Optional[Decimal] = None, stock_to: Optional[Decimal] = None,
) -> str:
    """The before -> after line shown to the owner before anything is written, e.g.
    'sale 'Dress', 2 -> 3, UGX 60,000 -> UGX 90,000. Stock goes from 5 to 4. Confirm?'"""
    def money(value) -> str:
        return f"{currency} {float(value):,.0f}"

    parts: List[str] = []
    if "quantity" in changes and _dec(changes["quantity"]) != _dec(transaction.quantity or 0):
        parts.append(f"{float(transaction.quantity or 0):g} → {float(changes['quantity']):g}")
    if "amount" in changes and _dec(changes["amount"]) != _dec(transaction.amount):
        parts.append(f"{money(transaction.amount)} → {money(changes['amount'])}")
    if "description" in changes and (changes["description"] or "") != (transaction.description or ""):
        parts.append(f"\"{transaction.description or 'no description'}\" → \"{changes['description']}\"")
    if "category" in changes and (changes["category"] or "") != (transaction.category or ""):
        parts.append(f"category {transaction.category or 'none'} → {changes['category']}")
    if "item_id" in changes:
        parts.append(f"{old_item_name or 'no product'} → {new_item_name or 'no product'}")
    if "transaction_date" in changes and changes["transaction_date"] != transaction.transaction_date:
        parts.append(
            f"{transaction.transaction_date:%d %b %Y} → {changes['transaction_date']:%d %b %Y}"
        )

    text = f"{phrase(transaction)}, " + ", ".join(parts) if parts else phrase(transaction)
    if stock_from is not None and stock_to is not None and stock_from != stock_to:
        text += f". Stock goes from {float(stock_from):g} to {float(stock_to):g}"
    return text + ". Confirm?"
