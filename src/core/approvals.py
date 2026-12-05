"""Approvals inbox: AI drafts, owner approves (AGENTS.md rule 3).

Every action that involves money goes through propose(). Nothing is paid,
ordered or sent until the approval is approved.

Flow:
    a = approvals.propose(business_id, module="inventory", action_type="reorder",
                          summary="Order 200 pizza boxes from Jake's ($124.00)",
                          payload={"supply_id": 14, "qty": 200}, amount=124.00)
    # owner clicks Approve in the command center:
    approvals.approve(a.id)
    #  -> emits "approval_approved" with the approval's details
    #  -> the proposing module's handler does the action, then calls mark_done(id)

If amount <= the business's rules.auto_approve_limit, propose() approves it
right away (and still emits "approval_approved").
"""

from __future__ import annotations

from typing import Any

from sqlalchemy import select

from src.core import db, events

PENDING, APPROVED, REJECTED, DONE = "pending", "approved", "rejected", "done"


class ApprovalError(ValueError):
    pass


def _event_data(a: db.Approval) -> dict[str, Any]:
    return {
        "business_id": a.business_id,
        "approval_id": a.id,
        "module": a.module,
        "action_type": a.action_type,
        "payload": dict(a.payload or {}),
        "summary": a.summary,
    }


def _auto_approve_limit(s, business_id: int) -> float:
    biz = s.get(db.Business, business_id)
    if biz is None:
        raise ApprovalError(f"No business with id {business_id}")
    return float((biz.config or {}).get("rules", {}).get("auto_approve_limit", 0) or 0)


def propose(
    business_id: int,
    module: str,
    action_type: str,
    summary: str,
    payload: dict[str, Any] | None = None,
    amount: float | None = None,
) -> db.Approval:
    """Create an approval request. Returns the saved Approval row."""
    payload = dict(payload or {})
    if amount is not None:
        payload["amount"] = round(float(amount), 2)

    with db.session() as s:
        limit = _auto_approve_limit(s, business_id)
        auto = amount is not None and 0 <= amount <= limit
        a = db.Approval(
            business_id=business_id, module=module, action_type=action_type,
            summary=summary, payload=payload, status=APPROVED if auto else PENDING,
        )
        if auto:
            a.payload = {**payload, "auto_approved": True}
        s.add(a)
        s.flush()
        data = _event_data(a)

    events.emit("approval_proposed", **data, status=a.status)
    if auto:
        events.emit("approval_approved", **data)
        return get(a.id)  # a handler may already have marked it done
    return a


def _load(s, approval_id: int, business_id: int | None) -> db.Approval:
    """Fetch an approval. With business_id, one from another business counts as not found."""
    a = s.get(db.Approval, approval_id)
    if a is None or (business_id is not None and a.business_id != business_id):
        raise ApprovalError(f"No approval with id {approval_id}")
    return a


def _set_status(approval_id: int, new: str, allowed_from: tuple[str, ...],
                business_id: int | None = None) -> db.Approval:
    with db.session() as s:
        a = _load(s, approval_id, business_id)
        if a.status not in allowed_from:
            raise ApprovalError(f"Approval {approval_id} is {a.status}, can't change it to {new}")
        a.status = new
    return a


def approve(approval_id: int, business_id: int | None = None) -> db.Approval:
    """Owner approves. The proposing module's 'approval_approved' handler does the work.

    Pass business_id whenever the id came from outside (a click, the AI): it must belong to that business.
    """
    a = _set_status(approval_id, APPROVED, (PENDING,), business_id)
    events.emit("approval_approved", **_event_data(a))
    return a


def reject(approval_id: int, business_id: int | None = None) -> db.Approval:
    a = _set_status(approval_id, REJECTED, (PENDING,), business_id)
    events.emit("approval_rejected", **_event_data(a))
    return a


def approve_all(business_id: int, ids: list[int] | None = None) -> list[db.Approval]:
    """Approve every pending request of this business (or just these ids). One event per approval."""
    pending = [a.id for a in list_approvals(business_id)]
    chosen = pending if ids is None else [i for i in ids if i in pending]
    return [approve(i, business_id) for i in chosen]


def within_limit(business_id: int, approval_id: int) -> bool:
    """True if this request costs nothing, or no more than the business's auto-approve limit.
    The AI may only apply requests like that, and only when the owner turned Auto-apply on."""
    with db.session() as s:
        a = _load(s, approval_id, business_id)
        amount = (a.payload or {}).get("amount")
        return amount is None or 0 <= float(amount) <= _auto_approve_limit(s, business_id)


def mark_done(approval_id: int) -> db.Approval:
    """Called by a module once it has actually carried out an approved action."""
    a = _set_status(approval_id, DONE, (APPROVED,))
    events.emit("approval_done", **_event_data(a))
    return a


def update(
    approval_id: int,
    summary: str | None = None,
    payload: dict[str, Any] | None = None,
    amount: float | None = None,
    business_id: int | None = None,
) -> db.Approval:
    """Owner edits a pending request before deciding (e.g. changes a qty or the email text).

    payload keys are merged into the existing payload. Emits "approval_edited".
    """
    with db.session() as s:
        a = _load(s, approval_id, business_id)
        if a.status != PENDING:
            raise ApprovalError(f"Approval {approval_id} is {a.status}; only pending ones can be edited")
        if summary is not None and summary.strip():
            a.summary = summary.strip()
        new_payload = {**(a.payload or {}), **(payload or {})}
        if amount is not None:
            new_payload["amount"] = round(float(amount), 2)
        a.payload = new_payload
        data = _event_data(a)
    events.emit("approval_edited", **data)
    return a


def get(approval_id: int) -> db.Approval | None:
    with db.session() as s:
        return s.get(db.Approval, approval_id)


def list_approvals(business_id: int, status: str | None = PENDING) -> list[db.Approval]:
    """Newest first. status=None returns every status."""
    with db.session() as s:
        q = select(db.Approval).where(db.Approval.business_id == business_id)
        if status:
            q = q.where(db.Approval.status == status)
        return list(s.scalars(q.order_by(db.Approval.created_at.desc(), db.Approval.id.desc())))
