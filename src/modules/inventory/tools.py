"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json

from src.modules.inventory import logic


def _line(x: logic.StockLine) -> dict:
    return {"name": x.name, "on_hand": x.qty, "unit": x.unit, "reorder_point": x.reorder_point,
            "low": x.low, "supplier": x.supplier, "unit_cost": x.unit_cost}


def check_stock(business_id: int, name: str = "") -> str:
    """How much of a supply/ingredient/product is on hand right now. Leave name empty to list everything.

    Args:
        business_id: The business to look at.
        name: Part of the supply name, e.g. "boxes" or "cheese". Empty for all supplies.
    """
    lines = logic.find_supplies(business_id, name) if name else logic.stock(business_id)
    if not lines:
        return json.dumps({"found": 0, "note": f"No supply matches '{name}'."})
    return json.dumps({"found": len(lines), "supplies": [_line(x) for x in lines]})


def low_stock_items(business_id: int) -> str:
    """Supplies at or below their reorder point (running low), most urgent first, with their supplier.

    Args:
        business_id: The business to look at.
    """
    lines = logic.stock(business_id, only_low=True)
    return json.dumps({"low_count": len(lines), "supplies": [_line(x) for x in lines]})


def draft_reorder(business_id: int, supply_names: str = "") -> str:
    """Draft reorder emails to suppliers and send them to the owner's approvals inbox.
    Nothing is ordered until the owner approves. With no names, reorders everything that is low.

    Args:
        business_id: The business ordering.
        supply_names: Comma-separated supply names to reorder, e.g. "cheese, boxes". Empty = all low items.
    """
    ids = None
    if supply_names.strip():
        found = {x.id: x for part in supply_names.split(",") for x in logic.find_supplies(business_id, part)}
        if not found:
            return json.dumps({"drafted": 0, "note": f"No supply matches '{supply_names}'."})
        waiting = logic.already_ordered(business_id)
        skipped = [found[i].name for i in found if i in waiting]
        ids = [i for i in found if i not in waiting]
        if not ids:
            return json.dumps({"drafted": 0, "note": f"Already waiting for approval or on order: {', '.join(skipped)}. "
                                                     "Check the approvals inbox on the Command Center."})
    made = logic.draft_and_propose(business_id, ids)
    if not made:
        return json.dumps({"drafted": 0, "note": "Nothing is low right now, so nothing was drafted."})
    return json.dumps({"drafted": len(made), "approvals": [
        {"id": a.id, "summary": a.summary, "amount": a.payload.get("amount"), "status": a.status} for a in made],
        "note": "Pending orders wait in the approvals inbox on the Command Center."})
