"""core/agent.py: tools from every enabled module, bound to the business, with a call log."""

import inspect
import json

from anthropic import beta_tool

from src.core import agent, approvals


def test_tools_come_from_enabled_modules_and_hide_business_id(shop):
    tools = agent.tools(shop)
    names = {t.__name__ for t in tools}
    assert {"get_open_orders", "get_sales_summary", "check_stock", "low_stock_items", "draft_reorder"} <= names
    for t in tools:
        assert "business_id" not in inspect.signature(t).parameters
        assert "business_id" not in json.dumps(beta_tool(t).to_dict()["input_schema"])


def test_bound_tool_fills_business_id_and_logs(shop):
    log = []
    check = next(t for t in agent.tools(shop, log) if t.__name__ == "check_stock")
    data = json.loads(check(name="mozzarella"))
    assert data["supplies"][0]["name"] == "Whole-milk mozzarella"
    assert log[0].name == "check_stock" and log[0].args == {"name": "mozzarella"}


def test_tool_errors_are_returned_not_raised(shop):
    log = []
    sales = next(t for t in agent.tools(shop, log) if t.__name__ == "get_sales_summary")
    assert "error" in json.loads(sales(days="lots"))


def test_chat_passes_tools_rules_and_history(shop, monkeypatch):
    seen = {}

    def fake_ask(prompt, tools=None, model="fast", system=None, **kw):
        seen.update(prompt=prompt, system=system)
        low = next(t for t in tools if t.__name__ == "low_stock_items")
        count = json.loads(low())["low_count"]
        return f"You have {count} things running low."

    monkeypatch.setattr(agent, "ask", fake_ask)
    reply = agent.chat(shop, "are we low on anything?",
                       history=[{"role": "user", "content": "hi"}, {"role": "assistant", "content": "Hello!"}])
    assert reply.text == "You have 3 things running low."
    assert [c.name for c in reply.tool_calls] == ["low_stock_items"]
    assert "Never estimate or guess" in seen["system"] and "Millburn Slice House" in seen["system"]
    assert "Owner: hi" in seen["prompt"] and "are we low on anything?" in seen["prompt"]
    assert "Ingredients" in seen["system"]          # uses the business's own words


def test_money_tools_only_create_approvals(shop, monkeypatch):
    from src.modules.inventory import logic as inv
    monkeypatch.setattr(inv, "ask", lambda *a, **k: "Hi, please send. Thanks")

    def fake_ask(prompt, tools=None, **kw):
        draft = next(t for t in tools if t.__name__ == "draft_reorder")
        return draft(supply_names="pizza boxes")

    monkeypatch.setattr(agent, "ask", fake_ask)
    before = len(approvals.list_approvals(shop))
    agent.chat(shop, "draft a box reorder")
    assert len(approvals.list_approvals(shop)) == before + 1
