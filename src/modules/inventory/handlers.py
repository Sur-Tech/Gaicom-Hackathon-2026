"""Event handlers for inventory. Each one takes the event's data dict."""

from __future__ import annotations

from src.modules.inventory import logic


def on_job_created(data: dict) -> dict:
    """Use up the supplies in each item's recipe."""
    return logic.deduct_for_items(data["business_id"], data.get("items", []))


def on_job_status_changed(data: dict) -> dict | None:
    """A cancelled job puts its supplies back."""
    if data.get("status") == "cancelled":
        return logic.restore_for_job(data["business_id"], data["job_id"])
    return None


def on_approval_approved(data: dict) -> str | None:
    """Owner approved one of our reorders: send it (mark it sent and done)."""
    if data.get("module") != logic.MODULE_NAME or data.get("action_type") != "reorder":
        return None
    logic.mark_sent(data["approval_id"], data.get("business_id"))
    return f"inventory: reorder #{data['approval_id']} sent"


def on_reorder_requested(data: dict) -> list[int]:
    """Another module (e.g. automations) asked for a reorder. Drafts it into the approvals inbox.

    data: business_id, supply_ids (optional list), supplier_id (optional: only that supplier's low items).
    """
    bid = data["business_id"]
    ids = data.get("supply_ids")
    if not ids and data.get("supplier_id"):
        ids = [x.id for x in logic.stock(bid, only_low=True) if x.supplier_id == data["supplier_id"]]
    if ids is not None:
        # Automations may fire every week: never draft something that's already waiting or on order.
        waiting = logic.already_ordered(bid)
        ids = [i for i in ids if i not in waiting]
        if not ids:
            return []
    return [a.id for a in logic.draft_and_propose(bid, ids)]
