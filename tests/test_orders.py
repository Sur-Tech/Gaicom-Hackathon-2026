"""Orders: ranking, new orders, status flow, and the AI tools."""

import json
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select

from src.core import db, events
from src.modules.orders import MODULE, logic
from src.modules.orders.tools import get_open_orders, get_sales_summary


def _offering(bid, name):
    with db.session() as s:
        return s.scalar(select(db.Offering).where((db.Offering.business_id == bid) & (db.Offering.name == name)))


def test_contract():
    from src.core import registry
    registry.validate(MODULE)


def test_cook_minutes():
    assert logic.cook_minutes([]) == 0
    assert logic.cook_minutes([(14, 1)]) == 14
    assert logic.cook_minutes([(14, 2), (4, 1)]) == 14 + 2 * 2


def test_small_order_beats_big_order_that_is_not_due_yet():
    # Both just came in. Catering: 45 min of work, due in 90. Slice: 4 min, due in 20.
    catering = logic.priority_score(waiting=2, until_promised=90, cook=45)
    slice_ = logic.priority_score(waiting=2, until_promised=20, cook=4)
    assert slice_ > catering
    # ...but a big order that is about to be late wins.
    assert logic.priority_score(waiting=30, until_promised=40, cook=45) > slice_


def test_create_order_emits_job_created_and_lands_in_queue(shop):
    seen = []
    events.subscribe("job_created", seen.append)
    cheese = _offering(shop, "Cheese Slice")
    job_id = logic.create_order(shop, {cheese.id: 2}, channel="phone", new_customer="Sam")
    assert seen and seen[0]["job_id"] == job_id
    assert seen[0]["items"] == [{"offering_id": cheese.id, "qty": 2}]
    assert seen[0]["total"] == 7.5
    queue = logic.kitchen_queue(shop)
    job = next(j for j in queue if j.id == job_id)
    assert job.customer == "Sam" and job.ready_at is not None
    with db.session() as s:
        assert s.get(db.Job, job_id).priority_score == job.score


def test_queue_puts_quick_order_ahead_of_far_off_catering(shop):
    now = datetime.now()
    pie, slice_ = _offering(shop, "Large Cheese Pie"), _offering(shop, "Cheese Slice")
    big = logic.create_order(shop, {pie.id: 15}, pickup=now + timedelta(hours=2), now=now)
    small = logic.create_order(shop, {slice_.id: 1}, now=now + timedelta(minutes=1))
    order = [j.id for j in logic.kitchen_queue(shop, now + timedelta(minutes=2)) if j.status == "new"]
    assert order.index(small) < order.index(big)


def test_status_flow(shop):
    slice_ = _offering(shop, "Cheese Slice")
    job_id = logic.create_order(shop, {slice_.id: 1})
    assert logic.advance(shop, job_id) == "in_progress"
    assert logic.advance(shop, job_id) == "done"
    with pytest.raises(logic.OrderError):
        logic.advance(shop, job_id)


def test_sold_out_items_are_blocked(shop):
    pie = _offering(shop, "Margherita Pie")
    with db.session() as s:
        biz = s.get(db.Business, shop)
        biz.config = {**biz.config, "out_of_stock": [pie.id]}
    with pytest.raises(logic.OrderError, match="Sold out"):
        logic.create_order(shop, {pie.id: 1})


def test_empty_order_is_rejected(shop):
    with pytest.raises(logic.OrderError):
        logic.create_order(shop, {})


def test_get_open_orders_tool(shop):
    data = json.loads(get_open_orders(shop))
    assert data["open_count"] == len(data["jobs"]) == logic.count_open(shop)
    assert {"id", "items", "estimated_ready", "running_late"} <= set(data["jobs"][0])


def test_get_sales_summary_tool(shop):
    week = json.loads(get_sales_summary(shop, 7))
    assert week["job_count"] == 20          # the seed has 20 orders in the last 7 days
    assert week["total_sales"] == pytest.approx(sum(week["sales_by_day"].values()), abs=0.05)
    assert week["top_items"][0]["qty"] >= week["top_items"][-1]["qty"]
    today = json.loads(get_sales_summary(shop, 1))
    assert today["job_count"] == 7
