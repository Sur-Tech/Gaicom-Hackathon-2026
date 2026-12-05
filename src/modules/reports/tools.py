"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json

from src.modules.reports import logic


def get_item_margins(business_id: int) -> str:
    """Profit margin of every item sold: price, cost of its ingredients/supplies (from the recipe),
    profit per item and margin %. Items under the owner's target margin are flagged low. Lowest first.

    Args:
        business_id: The business to look at.
    """
    rows = logic.margins(business_id)
    return json.dumps({"target_margin": logic.target_margin(business_id),
                       "items": [{**r, "margin_pct": round(r["margin"] * 100, 1)} for r in rows]})


def get_daily_sales(business_id: int, days: int = 14) -> str:
    """Sales and number of orders/jobs for each of the last N days (today included), oldest first.

    Args:
        business_id: The business to look at.
        days: How many days back, 1 to 90.
    """
    rows = logic.sales_by_day(business_id, max(1, min(int(days), 90)))
    return json.dumps({"days": [{**r, "day": r["day"].isoformat(), "weekday": r["day"].strftime("%A")} for r in rows],
                       "total": round(sum(r["sales"] for r in rows), 2)})
