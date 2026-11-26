from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from typing import List
from datetime import datetime, timedelta
from app.api.deps import get_db, get_current_user, require_owner
from app.models.user import User
from app.models.transaction import Transaction as TransactionModel
from app.schemas.transaction import Transaction, TransactionCreate, TransactionHistory, TransactionUpdate
from app.services.transaction_corrections import (
    CorrectionError, apply_edit, delete_transaction, get_owned_transaction,
)
import uuid

router = APIRouter()

@router.post("/", response_model=Transaction)
async def create_transaction(
    *,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    transaction_in: TransactionCreate
):
    from app.models.user import PlanType
    
    # Check limit for FREE users
    if current_user.plan_type == PlanType.FREE and current_user.transactions_this_month >= 100:
        raise HTTPException(
            status_code=403, 
            detail="Transaction limit reached for FREE plan. Please upgrade to PAID for unlimited transactions."
        )

    # Fall back to the user's own id if they somehow have no business_id yet
    # (should not happen post Stage A backfill, but keeps this endpoint safe).
    effective_business_id = current_user.business_id or current_user.id

    transaction = TransactionModel(
        **transaction_in.model_dump(),
        user_id=current_user.id,
        business_id=effective_business_id
    )
    db.add(transaction)
    
    # Increment usage counter
    current_user.transactions_this_month += 1
    db.add(current_user)
    
    await db.commit()
    await db.refresh(transaction)
    return transaction

@router.get("/", response_model=TransactionHistory)
async def read_transactions(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    skip: int = 0,
    limit: int = 100
):
    # Fall back to the user's own id if they somehow have no business_id yet
    # (should not happen post Stage A backfill, but keeps this endpoint safe).
    effective_business_id = current_user.business_id or current_user.id

    filters = [TransactionModel.business_id == effective_business_id]

    # Workers can only see the past week's activity, regardless of skip/limit.
    if current_user.role == "worker":
        filters.append(TransactionModel.transaction_date >= datetime.utcnow() - timedelta(days=7))

    # Total count
    count_stmt = select(func.count()).select_from(TransactionModel).where(*filters)
    count_result = await db.execute(count_stmt)
    total = count_result.scalar()

    # Items
    stmt = select(TransactionModel).where(*filters).offset(skip).limit(limit).order_by(TransactionModel.transaction_date.desc())
    result = await db.execute(stmt)
    items = result.scalars().all()

    return {"total": total, "items": items}


# ─── Correcting an entry (owner only, 2026-11-26) ────────────────────────────────────────────
# The owner can edit or delete any entry she recorded. A Worker never can: both endpoints are
# gated on require_owner, and everything is scoped to the caller's own business_id, so an id
# belonging to another business is a plain 404, never a silent success.
# The ripple (stock, cost of goods, customer balance) lives in
# app/services/transaction_corrections.py, shared with the chat layer so both routes behave alike.

async def _owned_or_404(db: AsyncSession, current_user: User, transaction_id: uuid.UUID) -> TransactionModel:
    business_id = current_user.business_id or current_user.id
    transaction = await get_owned_transaction(db, business_id, transaction_id)
    if transaction is None:
        raise HTTPException(status_code=404, detail="That entry isn't in your records.")
    return transaction


@router.put("/{transaction_id}", response_model=Transaction)
async def update_transaction(
    *,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_owner),
    transaction_id: uuid.UUID,
    transaction_in: TransactionUpdate,
):
    business_id = current_user.business_id or current_user.id
    transaction = await _owned_or_404(db, current_user, transaction_id)

    changes = transaction_in.model_dump(exclude_unset=True)
    if "type" in changes:
        if changes["type"] != transaction.type:
            raise HTTPException(
                status_code=400,
                detail="An entry can't change from a sale to an expense. Delete it and record the new one instead.",
            )
        changes.pop("type")

    if not changes:
        return transaction

    try:
        await apply_edit(db, business_id, transaction, changes)
    except CorrectionError as exc:
        await db.rollback()
        raise HTTPException(status_code=400, detail=str(exc))

    await db.commit()
    await db.refresh(transaction)
    return transaction


@router.delete("/{transaction_id}")
async def remove_transaction(
    *,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_owner),
    transaction_id: uuid.UUID,
):
    transaction = await _owned_or_404(db, current_user, transaction_id)
    try:
        described = await delete_transaction(db, transaction)
    except Exception:
        await db.rollback()
        raise
    await db.commit()
    return {"ok": True, "message": f"Deleted the {described}. Stock and profit have been updated."}
