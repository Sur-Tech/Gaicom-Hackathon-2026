"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads).

Tools return JSON text: exact numbers the AI must quote, never guess.
"""

from __future__ import annotations

import json

from src.modules.orders import logic


def get_open_orders(business_id: int) -> str:
    """List the open orders/jobs (new or in progress) in the order they should be made,
    with customer, items, promised time and estimated ready time.

    Args:
        business_id: The business to look at.
    """
    queue = logic.kitchen_queue(business_id)
    return json.dumps({
        "open_count": len(queue),
        "jobs": [{
            "id": j.id, "status": j.status, "customer": j.customer, "channel": j.channel,
            "items": [{"name": n, "qty": q} for n, q in j.items], "total": j.total,
            "placed": j.created_at.strftime("%H:%M"), "promised": j.promised.strftime("%H:%M"),
            "estimated_ready": j.ready_at.strftime("%H:%M"), "running_late": j.late,
        } for j in queue],
    })


def get_sales_summary(business_id: int, days: int = 7) -> str:
    """Sales for the last N days (today included): total, number of orders/jobs,
    average ticket, sales by day, and the top-selling items by quantity.

    Args:
        business_id: The business to look at.
        days: How many days back to include. 1 means today only, 7 means this past week.
    """
    return json.dumps(logic.sales_summary(business_id, days))
