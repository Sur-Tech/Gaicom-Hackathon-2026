"""Inventory: recipe deductions, reorders through approvals, deliveries, 86, shelf photos, tools."""

import json

import pytest
from sqlalchemy import select

from src.core import approvals, db, events
from src.core.llm import LLMError
from src.modules.inventory import MODULE, logic
from src.modules.inventory.tools import check_stock, draft_reorder, low_stock_items
from src.modules.orders import logic as orders


def _supply(bid, name):
    with db.session() as s:
        return s.scalar(select(db.Supply).where((db.Supply.business_id == bid) & (db.Supply.name == name)))


def _offering(bid, name):
    with db.session() as s:
        return s.scalar(select(db.Offering).where((db.Offering.business_id == bid) & (db.Offering.name == name)))


@pytest.fixture
def no_ai(monkeypatch):
    def fail(*a, **k):
        raise LLMError("AI off")
    monkeypatch.setattr(logic, "ask", fail)


@pytest.fixture
def fake_ai(monkeypatch):
    calls = []
    def fake(prompt, **kw):
        calls.append((prompt, kw))
        return "Hi team, please send the order below. Thanks! Maria"
    monkeypatch.setattr(logic, "ask", fake)
    return calls


def test_contract():
    from src.core import registry
    registry.validate(MODULE)


def test_new_order_deducts_recipe(shop):
    pie = _offering(shop, "Large Pepperoni Pie")
    before = {n: _supply(shop, n).qty_on_hand for n in ("Whole-milk mozzarella", "Pepperoni", "Pizza boxes (16 in)")}
    orders.create_order(shop, {pie.id: 2})
    assert _supply(shop, "Whole-milk mozzarella").qty_on_hand == pytest.approx(before["Whole-milk mozzarella"] - 1.5)
    assert _supply(shop, "Pepperoni").qty_on_hand == pytest.approx(before["Pepperoni"] - 0.6)
    assert _supply(shop, "Pizza boxes (16 in)").qty_on_hand == before["Pizza boxes (16 in)"] - 2


def test_cancel_puts_stock_back(shop):
    pie = _offering(shop, "Large Cheese Pie")
    before = _supply(shop, "Pizza dough ball (16 in)").qty_on_hand
    job = orders.create_order(shop, {pie.id: 3})
    orders.set_status(shop, job, "cancelled")
    assert _supply(shop, "Pizza dough ball (16 in)").qty_on_hand == before


def test_supply_low_event_when_crossing_reorder_point(shop):
    seen = []
    events.subscribe("supply_low", seen.append)
    knots = _offering(shop, "Garlic Knots (6)")       # 0.33 dough each; dough 64, reorder at 40
    orders.create_order(shop, {knots.id: 75})     # 64 - 24.75 = 39.25
    assert [e["name"] for e in seen] == ["Pizza dough ball (16 in)"]


def _reject_seeded_reorder(bid):
    for a in approvals.list_approvals(bid):
        if a.module == "inventory":
            approvals.reject(a.id)


def test_reorder_skips_what_is_already_waiting_for_approval(shop):
    names = [x["name"] for g in logic.reorder_groups(shop) for x in g.lines]
    assert "Whole-milk mozzarella" not in names                    # the seed has a pending mozzarella reorder
    _reject_seeded_reorder(shop)
    assert "Whole-milk mozzarella" in [x["name"] for g in logic.reorder_groups(shop) for x in g.lines]


def test_reorder_groups_by_supplier(shop):
    _reject_seeded_reorder(shop)
    groups = logic.reorder_groups(shop)
    by = {g.supplier: [x["name"] for x in g.lines] for g in groups}
    assert set(by["Jake's Restaurant Supply"]) == {"Whole-milk mozzarella", "Pizza boxes (16 in)"}
    assert by["Garden State Fresh Produce"] == ["Green peppers"]
    jakes = next(g for g in groups if g.supplier.startswith("Jake"))
    assert jakes.total == pytest.approx(60 * 4.10 + 200 * 0.62)


def test_draft_uses_ai_then_goes_to_approvals(shop, fake_ai):
    _reject_seeded_reorder(shop)
    made = logic.draft_and_propose(shop)
    assert len(fake_ai) == 2                                       # one email per supplier
    assert "Keep the quantities exactly" in fake_ai[0][0]
    jakes = next(a for a in made if "Jake" in a.summary)
    assert jakes.status == "pending" and jakes.payload["message"].startswith("Hi team")
    produce = next(a for a in made if "Garden" in a.summary)
    assert produce.status == "done"                                # $21 is under the $50 limit: auto-approved + sent
    assert produce.payload["amount"] == 21.0


def test_template_email_when_ai_is_off(shop, no_ai):
    d = logic.write_email(shop, logic.reorder_groups(shop)[0])
    assert not d.ai_written and "- 200 Pizza boxes (16 in)" in d.email and "Millburn Slice House" in d.email


def test_approve_sends_then_receive_adds_stock(shop, no_ai):
    _reject_seeded_reorder(shop)
    jakes = next(a for a in logic.draft_and_propose(shop) if "Jake" in a.summary)
    approvals.approve(jakes.id)
    assert approvals.get(jakes.id).status == "done"
    assert jakes.id in [a.id for a in logic.on_order(shop)]
    before = _supply(shop, "Pizza boxes (16 in)").qty_on_hand
    logic.receive(shop, jakes.id)
    assert _supply(shop, "Pizza boxes (16 in)").qty_on_hand == before + 200
    assert jakes.id not in [a.id for a in logic.on_order(shop)]
    with pytest.raises(logic.InventoryError):
        logic.receive(shop, jakes.id)


def test_seeded_reorder_approval_works(shop):
    seeded = next(a for a in approvals.list_approvals(shop) if a.module == "inventory")
    approvals.approve(seeded.id)
    before = _supply(shop, "Whole-milk mozzarella").qty_on_hand
    logic.receive(shop, seeded.id)
    assert _supply(shop, "Whole-milk mozzarella").qty_on_hand == before + 60


def test_86_blocks_orders(shop):
    pie = _offering(shop, "White Pie")
    logic.set_sold_out(shop, pie.id)
    assert pie.id in orders.out_of_stock_ids(shop)
    with pytest.raises(orders.OrderError):
        orders.create_order(shop, {pie.id: 1})
    logic.set_sold_out(shop, pie.id, False)
    orders.create_order(shop, {pie.id: 1})


def test_cannot_make_when_supply_runs_out(shop):
    logic.set_counts(shop, {_supply(shop, "Ricotta").id: 0})
    assert "Ricotta" in logic.cannot_make(shop)[_offering(shop, "White Pie").id]


def test_reorder_requested_event(shop, no_ai):
    produce = _supply(shop, "Green peppers").supplier_id
    ids = events.emit("reorder_requested", business_id=shop, supplier_id=produce)
    made = [a for r in ids if r for a in r]
    assert len(made) == 1 and "Green peppers" in approvals.get(made[0]).payload["lines"][0]["name"]


def test_count_from_photo_matches_names(shop, monkeypatch, tmp_path):
    img = tmp_path / "shelf.jpg"
    img.write_bytes(b"fake")
    answer = ('```json\n{"items": [{"name": "Pizza boxes (16 in)", "count": 120, "note": "stack"},'
              '{"name": "Unicorn horns", "count": 2}, {"name": "crushed tomatoes", "count": 30}]}\n```')
    monkeypatch.setattr(logic, "ask", lambda prompt, **kw: answer)
    rows = logic.count_from_photo(shop, img)
    assert [(r["name"], r["counted"]) for r in rows] == [("Pizza boxes (16 in)", 120.0), ("Crushed tomatoes", 30.0)]
    logic.set_counts(shop, {r["supply_id"]: r["counted"] for r in rows}, source="photo")
    assert _supply(shop, "Pizza boxes (16 in)").qty_on_hand == 120


def test_check_stock_tool(shop):
    data = json.loads(check_stock(shop, "mozzarella"))
    assert data["supplies"][0]["name"] == "Whole-milk mozzarella" and data["supplies"][0]["low"]
    assert json.loads(check_stock(shop, "boxes"))["supplies"][0]["name"] == "Pizza boxes (16 in)"
    assert json.loads(check_stock(shop))["found"] == 15


def test_low_stock_items_tool(shop):
    data = json.loads(low_stock_items(shop))
    assert data["low_count"] == 3


def test_draft_reorder_tool(shop, no_ai):
    assert json.loads(draft_reorder(shop, "mozzarella"))["drafted"] == 0      # seeded request already pending
    data = json.loads(draft_reorder(shop, "pizza boxes"))
    assert data["drafted"] == 1 and data["approvals"][0]["status"] == "pending"
    assert json.loads(draft_reorder(shop, "unicorn"))["drafted"] == 0
