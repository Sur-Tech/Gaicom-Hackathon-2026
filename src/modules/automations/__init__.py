"""Automations module: plain-English rules -> checked JSON rules that run on a schedule or event.

Listens:  clock_tick, supply_low, job_created, bill_added
Emits:    automation_saved, automation_ran, reorder_requested, pay_bills_requested
"""

from src.modules.automations.handlers import on_bill_added, on_clock_tick, on_job_created, on_supply_low
from src.modules.automations.tools import list_automations, run_automation

MODULE = {
    "name": "automations",
    "label": {"default": "Automations"},
    "tools": [list_automations, run_automation],
    "handlers": {"clock_tick": on_clock_tick, "supply_low": on_supply_low,
                 "job_created": on_job_created, "bill_added": on_bill_added},
    "page": "pages/automations.py",
}
