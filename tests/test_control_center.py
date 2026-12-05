"""core/control.py: the dashboard AI. Claude is faked; each fake plays one scripted run of tool calls."""

import json
from types import SimpleNamespace

import pytest

from src.core import approvals, control, db, events, llm
from src.core.approvals import ApprovalError
from src.core.llm import LLMError


@pytest.fixture(autouse=True)
def fresh_budget():
    control.reset_budget()
    yield
    control.reset_budget()


@pytest.fixture
def no_email_ai(monkeypatch):
    """Reorder drafting writes an email with the AI; use a fixed text instead."""
    from src.modules.inventory import logic as inv
    monkeypatch.setattr(inv, "ask", lambda *a, **k: "Hi, please send these. Thanks")


def script(monkeypatch, steps, seen=None):
    """Fake ask(): call the named tools in order, then answer with the last result's text."""
    def fake_ask(prompt, tools=None, system=None, max_turns=None, **kw):
        by_name = {t.__name__: t for t in tools}
        if seen is not None:
            seen.update(prompt=prompt, system=system, max_turns=max_turns, names=set(by_name))
        out = [by_name[name](**args) for name, args in steps]
        return "Done. " + (out[-1] if out else "")
    monkeypatch.setattr(control, "ask", fake_ask)


def other_business() -> int:
    with db.session() as s:
        b = db.Business(name="Other Salon", type="hair_salon",
                        config={"enabled_modules": ["inventory"], "rules": {"auto_approve_limit": 0}})
        s.add(b)
        s.flush()
        return b.id


def pending_request(business_id: int, amount: float | None = 500.0) -> int:
    return approvals.propose(business_id, "bills", "pay_bill", "Pay the test bill", amount=amount).id


# --- one interface for every module ------------------------------------------------------

def test_every_module_and_core_tool_is_offered_without_business_id(shop, monkeypatch):
    seen = {}
    script(monkeypatch, [], seen)
    control.run(shop, "hi")
    assert {"get_open_orders", "check_stock", "list_bills", "get_schedule", "list_customers",
            "get_item_margins", "list_deadlines", "list_automations"} <= seen["names"]
    assert {"get_dashboard_snapshot", "list_pending_approvals", "approve_request",
            "reject_request", "open_page"} <= seen["names"]
    assert seen["max_turns"] == control.MAX_TURNS
    assert "Auto-apply is OFF" in seen["system"] and "inventory" in seen["system"]


def test_one_question_uses_several_modules(shop, monkeypatch):
    script(monkeypatch, [("low_stock_items", {}), ("list_bills", {}), ("get_daily_sales", {}),
                         ("list_customers", {"limit": 2}), ("get_dashboard_snapshot", {})])
    reply = control.run(shop, "how are we doing?")
    assert [c.name for c in reply.tool_calls] == [
        "low_stock_items", "list_bills", "get_daily_sales", "list_customers", "get_dashboard_snapshot"]
    assert all("error" not in json.loads(c.result) for c in reply.tool_calls)
    snap = json.loads(reply.tool_calls[-1].result)
    assert len(snap["low_supplies"]) == 3


def test_money_actions_wait_in_the_queue_and_come_back_as_new_cards(shop, monkeypatch, no_email_ai):
    before = {a.id for a in approvals.list_approvals(shop)}
    script(monkeypatch, [("draft_reorder", {"supply_names": "pizza boxes"})])
    reply = control.run(shop, "order boxes")
    assert reply.screen.new_approvals and not set(reply.screen.new_approvals) & before
    for i in reply.screen.new_approvals:
        assert approvals.get(i).status == "pending"


def test_open_page_sets_the_screen_and_rejects_unknown_pages(shop, monkeypatch):
    script(monkeypatch, [("open_page", {"page": "nowhere"}), ("open_page", {"page": "bills", "filter": "Jake"})])
    reply = control.run(shop, "show me bills from Jake")
    assert "error" in json.loads(reply.tool_calls[0].result)
    assert (reply.screen.page, reply.screen.filter) == ("bills", "Jake")


# --- human in the loop --------------------------------------------------------------------

def test_ai_cannot_approve_when_auto_apply_is_off(shop, monkeypatch):
    aid = pending_request(shop)
    script(monkeypatch, [("approve_request", {"approval_id": aid}), ("reject_request", {"approval_id": aid})])
    reply = control.run(shop, "approve it", auto_apply=False)
    assert approvals.get(aid).status == "pending"
    assert reply.screen.applied == [] and reply.screen.rejected == []


def test_auto_apply_only_within_the_limit(shop, monkeypatch):
    limit = float(db_rules(shop).get("auto_approve_limit") or 0)
    big = pending_request(shop, amount=limit + 100)
    free = pending_request(shop, amount=None)            # costs nothing: fine to apply
    fired = []
    events.subscribe("approval_approved", fired.append)
    script(monkeypatch, [("approve_request", {"approval_id": big}), ("approve_request", {"approval_id": free})])
    reply = control.run(shop, "approve everything", auto_apply=True)
    assert approvals.get(big).status == "pending"
    assert approvals.get(free).status in ("approved", "done")
    assert reply.screen.applied == [free]
    assert [d["approval_id"] for d in fired] == [free]


def db_rules(business_id: int) -> dict:
    with db.session() as s:
        return (s.get(db.Business, business_id).config or {}).get("rules", {})


def test_approve_all_approves_every_pending_one_with_events(shop):
    ids = [pending_request(shop), pending_request(shop)]
    fired = []
    events.subscribe("approval_approved", fired.append)
    done = approvals.approve_all(shop)
    assert {a.id for a in done} >= set(ids)
    assert approvals.list_approvals(shop) == []
    assert {d["approval_id"] for d in fired} >= set(ids)


# --- tenant isolation ---------------------------------------------------------------------

def test_another_business_cannot_touch_my_approvals(shop, monkeypatch):
    mine = pending_request(shop)
    other = other_business()
    with pytest.raises(ApprovalError):
        approvals.approve(mine, business_id=other)
    with pytest.raises(ApprovalError):
        approvals.reject(mine, business_id=other)
    with pytest.raises(ApprovalError):
        approvals.update(mine, summary="hacked", business_id=other)
    assert approvals.approve_all(other, [mine]) == []

    script(monkeypatch, [("list_pending_approvals", {}), ("approve_request", {"approval_id": mine})])
    reply = control.run(other, "approve request", auto_apply=True)
    assert json.loads(reply.tool_calls[0].result)["pending"] == []
    assert "error" in json.loads(reply.tool_calls[1].result)
    assert approvals.get(mine).status == "pending"


def test_module_lookups_stay_inside_the_business(shop, monkeypatch):
    other = other_business()
    script(monkeypatch, [("check_stock", {"name": "mozzarella"}), ("get_dashboard_snapshot", {})])
    reply = control.run(other, "mozzarella?")
    assert json.loads(reply.tool_calls[0].result).get("supplies", []) == []
    assert json.loads(reply.tool_calls[1].result)["low_supplies"] == []


def test_automations_of_another_business_are_left_alone(shop):
    from src.modules.automations import logic as auto
    with db.session() as s:
        a = db.Automation(business_id=shop, description="Test rule", trigger="clock_tick", enabled=True)
        s.add(a)
        s.flush()
    other = other_business()
    auto.set_enabled(other, a.id, not a.enabled)
    auto.delete(other, a.id)
    with db.session() as s:
        still = s.get(db.Automation, a.id)
        assert still is not None and still.enabled == a.enabled


# --- budgets ------------------------------------------------------------------------------

def test_message_budget_per_business(shop, monkeypatch):
    script(monkeypatch, [])
    monkeypatch.setattr(control, "MAX_MESSAGES_PER_HOUR", 2)
    control.run(shop, "1")
    control.run(shop, "2")
    with pytest.raises(LLMError):
        control.run(shop, "3")
    control.run(other_business(), "different business has its own budget")


def _msg(text, stop):
    return SimpleNamespace(stop_reason=stop, content=[SimpleNamespace(type="text", text=text)])


def test_turn_cap_stops_the_tool_loop():
    runner = iter([_msg("", "tool_use")] * 20)
    text = llm._capped(runner, 3)
    assert "stopped after 3 steps" in text


def test_turn_cap_returns_the_final_answer():
    runner = iter([_msg("", "tool_use"), _msg("All good.", "end_turn")])
    assert llm._capped(runner, 8) == "All good."
