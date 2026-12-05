"""Event handlers for bills. Each one takes the event's data dict."""

from __future__ import annotations

from datetime import date, timedelta

from src.core import approvals
from src.modules.bills import logic


def on_approval_approved(data: dict) -> str | None:
    """Owner approved paying a bill: record it as paid (a real app would send the payment here)."""
    if data.get("module") != logic.MODULE_NAME or data.get("action_type") != "pay_bill":
        return None
    money_id = (data.get("payload") or {}).get("money_id")
    if money_id:
        logic.mark_paid(data["business_id"], int(money_id))
    approvals.mark_done(data["approval_id"])
    return f"bills: paid #{money_id}"


def on_pay_bills_requested(data: dict) -> list[int]:
    """Another module (e.g. automations) asked to pay bills due within N days. Proposes each one."""
    bid, days = data["business_id"], int(data.get("days", 7))
    waiting = logic.pending_payment_ids(bid)
    made = []
    for m in logic.bills(bid):
        if m.due_date and m.due_date <= date.today() + timedelta(days=days) and m.id not in waiting:
            made.append(logic.propose_payment(bid, m.id).id)
    return made
