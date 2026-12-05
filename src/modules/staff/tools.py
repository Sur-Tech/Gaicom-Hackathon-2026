"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json
from datetime import date

from src.modules.staff import logic


def get_schedule(business_id: int, days: int = 7) -> str:
    """Who is working when: shifts from today for the next N days, with staff names and hours.

    Args:
        business_id: The business to look at.
        days: How many days ahead, including today (1 to 14).
    """
    names = {p.id: p.name for p in logic.team(business_id)}
    rows = logic.shifts(business_id, date.today(), max(1, min(int(days), 14)))
    return json.dumps({"shifts": [{"name": names.get(s.staff_id, "?"), "day": s.start.strftime("%A %b %d"),
                                   "start": s.start.strftime("%H:%M"), "end": s.end.strftime("%H:%M")} for s in rows]})


def suggest_staffing(business_id: int) -> str:
    """Suggested number of staff for each weekday, based on how many orders/jobs usually come in
    that day and its busiest hour (from the last 4 weeks of history).

    Args:
        business_id: The business to look at.
    """
    return json.dumps({"days": [{"weekday": p.weekday, "average_jobs": p.avg_jobs, "busiest_hour": p.busiest_hour,
                                 "staff_needed": p.people, "shift": f"{p.shift_start:02d}:00-{p.shift_end:02d}:00"}
                                for p in logic.suggest(business_id)]})
