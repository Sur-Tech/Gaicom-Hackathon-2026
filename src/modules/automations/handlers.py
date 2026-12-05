"""Event handlers for automations. Each one takes the event's data dict."""

from __future__ import annotations

from src.modules.automations import logic


def on_clock_tick(data: dict) -> list:
    """app.py emits clock_tick about once a minute: run any scheduled automation that is due."""
    return logic.run_due(data["business_id"])


def on_supply_low(data: dict) -> list:
    return logic.run_for_event(data["business_id"], "supply_low")


def on_job_created(data: dict) -> list:
    return logic.run_for_event(data["business_id"], "job_created")


def on_bill_added(data: dict) -> list:
    return logic.run_for_event(data["business_id"], "bill_added")
