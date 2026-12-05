"""Automations: English -> checked rule, plain-English echo, conditions, actions via events, schedules."""

import json
from datetime import datetime, timedelta

import pytest

from src.core import approvals, db, events
from src.modules.automations import MODULE, logic
from src.modules.automations.tools import list_automations, run_automation

MOZZ_RULE = {"trigger": "weekly:fri@14:00",
             "conditions": [{"type": "supply_below", "supply": "whole-milk mozzarella", "qty": 10}],
             "action": {"type": "draft_reorder", "supplier": "jake's restaurant supply"}}


@pytest.fixture(autouse=True)
def no_ai_email(monkeypatch):
    from src.core.llm import LLMError
    from src.modules.inventory import logic as inv
    def off(*a, **k):
        raise LLMError("off")
    monkeypatch.setattr(inv, "ask", off)


def _set_qty(bid, name, qty):
    from sqlalchemy import update
    with db.session() as s:
        s.execute(update(db.Supply).where((db.Supply.business_id == bid) & (db.Supply.name == name))
                  .values(qty_on_hand=qty))


def test_contract():
    from src.core import registry
    registry.validate(MODULE)


def test_validate_normalizes_names(shop):
    rule = logic.validate(shop, MOZZ_RULE)
    assert rule.conditions[0]["supply"] == "Whole-milk mozzarella"
    assert rule.action["supplier"] == "Jake's Restaurant Supply"


@pytest.mark.parametrize("bad", [
    {**MOZZ_RULE, "trigger": "hourly"},
    {**MOZZ_RULE, "trigger": "weekly:funday@14:00"},
    {**MOZZ_RULE, "trigger": "daily@25:00"},
    {**MOZZ_RULE, "conditions": [{"type": "supply_below", "supply": "unicorn", "qty": 1}]},
    {**MOZZ_RULE, "conditions": [{"type": "weather_is_nice"}]},
    {**MOZZ_RULE, "action": {"type": "wire_money"}},
    {**MOZZ_RULE, "action": {"type": "draft_reorder", "supplier": "Nobody Inc"}},
])
def test_validate_rejects_anything_not_allowed(shop, bad):
    with pytest.raises(logic.AutomationError):
        logic.validate(shop, bad)


def test_describe_in_plain_english(shop):
    d = logic.describe(shop, logic.validate(shop, MOZZ_RULE))
    assert d == {"when": "Every Friday at 2 PM", "if": ["Whole-milk mozzarella is below 10 lb"],
                 "then": "Draft a reorder of everything low from Jake's Restaurant Supply (waits for your OK)"}


def test_parse_rule_uses_smart_model_and_validates(shop, monkeypatch):
    seen = {}
    def fake(prompt, model="fast", **kw):
        seen.update(prompt=prompt, model=model)
        return "```json\n" + json.dumps({"ok": True, **MOZZ_RULE}) + "\n```"
    monkeypatch.setattr(logic, "ask", fake)
    rule = logic.parse_rule(shop, "every Friday 2pm, if mozzarella < 10 lbs, draft a reorder to the dairy supplier")
    assert seen["model"] == "smart"
    assert "Whole-milk mozzarella (unit: lb)" in seen["prompt"] and "dairy" in seen["prompt"]
    assert rule.trigger == "weekly:fri@14:00"


def test_parse_rule_can_say_no(shop, monkeypatch):
    monkeypatch.setattr(logic, "ask", lambda *a, **k: '{"ok": false, "reason": "I cannot post to Instagram."}')
    with pytest.raises(logic.AutomationError, match="Instagram"):
        logic.parse_rule(shop, "post our specials on Instagram")


def test_run_now_conditions_not_met(shop):
    aid = logic.save(shop, "mozz rule", logic.validate(shop, MOZZ_RULE))
    r = logic.run(shop, aid)                      # mozzarella is 22 lb, not below 10
    assert not r.met and r.checks == [(False, "Whole-milk mozzarella: 22 lb on hand")]


def test_run_now_drafts_reorder_through_approvals(shop):
    for a in approvals.list_approvals(shop):          # clear the seeded mozzarella request
        approvals.reject(a.id)
    _set_qty(shop, "Whole-milk mozzarella", 8)
    aid = logic.save(shop, "mozz rule", logic.validate(shop, MOZZ_RULE))
    r = logic.run(shop, aid)
    assert r.met and "Drafted 1" in r.did
    pending = approvals.list_approvals(shop)
    assert len(pending) == 1 and "Jake's" in pending[0].summary


def test_create_task_and_pay_bills_actions(shop):
    t = logic.save(shop, "remind", logic.validate(shop, {"trigger": "manual", "conditions": [],
                                                       "action": {"type": "create_task", "title": "Call Dev"}}))
    assert logic.run(shop, t).did == "Added to-do: Call Dev"
    p = logic.save(shop, "pay", logic.validate(shop, {"trigger": "manual", "conditions": [
        {"type": "bills_due_within", "days": 7}], "action": {"type": "pay_bills_due", "days": 7}}))
    r = logic.run(shop, p)
    assert r.met and "Sent 1 payment" in r.did     # Garden State already has a pending request


def test_schedule_timing():
    fri_2pm = datetime(2026, 12, 4, 14, 0)        # a Friday
    assert logic.due_now("weekly:fri@14:00", fri_2pm + timedelta(minutes=1), None)
    assert not logic.due_now("weekly:fri@14:00", fri_2pm - timedelta(minutes=1), None)
    assert not logic.due_now("weekly:fri@14:00", fri_2pm + timedelta(minutes=5), fri_2pm + timedelta(minutes=1))
    assert not logic.due_now("weekly:mon@14:00", fri_2pm + timedelta(minutes=1), None)
    assert logic.due_now("daily@09:00", fri_2pm, fri_2pm - timedelta(days=1))


def test_clock_tick_runs_due_schedules_once(shop):
    now = datetime.now()
    aid = logic.save(shop, "daily", logic.validate(shop, {
        "trigger": f"daily@{max(0, now.hour - 1):02d}:00", "conditions": [],
        "action": {"type": "create_task", "title": "Daily check"}}))
    first = logic.run_due(shop, now)
    assert len(first) == 1 and first[0].met
    assert logic.run_due(shop, now + timedelta(minutes=1)) == []
    assert any(r["automation_id"] == aid for r in logic.last_runs(shop))


def test_event_trigger_runs_on_supply_low(shop):
    aid = logic.save(shop, "on low", logic.validate(shop, {
        "trigger": "event:supply_low", "conditions": [], "action": {"type": "create_task", "title": "Check stock"}}))
    events.emit("supply_low", business_id=shop, supply_id=1, name="x")
    assert any(r["automation_id"] == aid and r["met"] for r in logic.last_runs(shop))


def test_tools(shop):
    aid = logic.save(shop, "mozz rule", logic.validate(shop, MOZZ_RULE))
    listed = json.loads(list_automations(shop))
    assert listed["count"] == 1 and listed["automations"][0]["when"] == "Every Friday at 2 PM"
    ran = json.loads(run_automation(shop, aid))
    assert ran["conditions_met"] is False and ran["checks"][0]["found"].startswith("Whole-milk")
    assert "error" in json.loads(run_automation(shop, 999))


def test_repeat_runs_do_not_duplicate_reorders(shop):
    rule = logic.validate(shop, {"trigger": "manual", "conditions": [],
                                 "action": {"type": "draft_reorder", "supplies": ["Whole-milk mozzarella"]}})
    aid = logic.save(shop, "mozz", rule)
    assert logic.run(shop, aid).did == "Nothing needed reordering."   # seeded request already pending
    before = len(approvals.list_approvals(shop))
    logic.run(shop, logic.save(shop, "jake", logic.validate(shop, MOZZ_RULE | {"conditions": []})))
    after = approvals.list_approvals(shop)
    assert len(after) == before + 1 and "mozzarella" not in after[0].summary   # boxes only
