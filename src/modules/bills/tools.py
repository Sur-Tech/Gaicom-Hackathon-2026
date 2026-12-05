"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json
from datetime import date

from src.modules.bills import logic


def list_bills(business_id: int, status: str = "unpaid") -> str:
    """Bills the business owes (money out), soonest due first, with vendor, amount, due date and category.

    Args:
        business_id: The business to look at.
        status: "unpaid" (default), "paid", or "all".
    """
    rows = logic.bills(business_id, None if status == "all" else status)
    today = date.today()
    return json.dumps({
        "count": len(rows), "total": round(sum(m.amount for m in rows), 2), "today": today.isoformat(),
        "bills": [{"id": m.id, "vendor": m.vendor, "amount": m.amount, "status": m.status,
                   "due_date": m.due_date.isoformat() if m.due_date else None,
                   "days_until_due": (m.due_date - today).days if m.due_date else None,
                   "category": m.category} for m in rows]})


def propose_bill_payment(business_id: int, vendor: str) -> str:
    """Ask the owner to approve paying an unpaid bill. Creates a request in the approvals inbox;
    nothing is paid until the owner approves it.

    Args:
        business_id: The business paying.
        vendor: Part of the vendor's name, e.g. "Garden State".
    """
    matches = [m for m in logic.bills(business_id) if vendor.lower() in (m.vendor or "").lower()]
    if not matches:
        return json.dumps({"created": False, "note": f"No unpaid bill from '{vendor}'."})
    try:
        a = logic.propose_payment(business_id, matches[0].id)
    except logic.BillError as e:
        return json.dumps({"created": False, "note": str(e)})
    return json.dumps({"created": True, "approval_id": a.id, "summary": a.summary, "status": a.status})
