"""Functions the AI may call. Typed, with docstrings (the docstring is what the AI reads)."""

from __future__ import annotations

import json

from src.modules.automations import logic


def list_automations(business_id: int) -> str:
    """The owner's saved automations (rules that run on a schedule or when something happens),
    with what each one does in plain English and whether it's switched on.

    Args:
        business_id: The business to look at.
    """
    out = []
    for a in logic.list_all(business_id):
        d = logic.describe(business_id, logic.rule_of(a))
        out.append({"id": a.id, "owner_words": a.description, "enabled": a.enabled,
                    "when": d["when"], "if": d["if"], "then": d["then"]})
    return json.dumps({"count": len(out), "automations": out})


def run_automation(business_id: int, automation_id: int) -> str:
    """Run one saved automation now: check its conditions against live data and, if they pass,
    do its action (actions that cost money only create approval requests).

    Args:
        business_id: The business.
        automation_id: The automation's id from list_automations.
    """
    try:
        r = logic.run(business_id, automation_id)
    except logic.AutomationError as e:
        return json.dumps({"error": str(e)})
    return json.dumps({"conditions_met": r.met, "checks": [{"passed": ok, "found": t} for ok, t in r.checks],
                       "result": r.did})
