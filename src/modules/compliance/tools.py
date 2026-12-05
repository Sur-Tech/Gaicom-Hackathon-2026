"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json
from datetime import date, timedelta

from src.modules.compliance import logic


def list_deadlines(business_id: int, days: int = 60) -> str:
    """Open deadlines (licenses, inspections, maintenance and other to-dos) due in the next N days,
    soonest first, with who is responsible. Overdue ones are included.

    Args:
        business_id: The business to look at.
        days: How far ahead to look.
    """
    names = logic.people(business_id)
    today = date.today()
    rows = [t for t in logic.tasks(business_id) if t.due_date is None or t.due_date <= today + timedelta(days=days)]
    return json.dumps({"today": today.isoformat(), "deadlines": [
        {"title": t.title, "kind": t.kind, "due_date": t.due_date.isoformat() if t.due_date else None,
         "days_left": (t.due_date - today).days if t.due_date else None,
         "assigned_to": names.get(t.assignee_id)} for t in rows]})
