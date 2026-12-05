"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json

from src.modules.customers import logic


def list_customers(business_id: int, limit: int = 50) -> str:
    """The business's customers with phone, email and notes, sorted by name.

    Args:
        business_id: The business to look at.
        limit: The most customers to return.
    """
    rows = logic.customers(business_id)
    return json.dumps({"count": len(rows), "customers": [logic.as_dict(p) for p in rows[:limit]]})


def find_customers(business_id: int, query: str) -> str:
    """Search customers by name, phone, email or notes (e.g. "allergy" or a surname).

    Args:
        business_id: The business to look at.
        query: Words to search for.
    """
    rows = logic.customers(business_id, query)
    return json.dumps({"query": query, "count": len(rows), "customers": [logic.as_dict(p) for p in rows]})
