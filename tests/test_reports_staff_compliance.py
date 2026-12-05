"""Reports, staff and compliance: logic + one test per tool."""

import json
from datetime import date, time, timedelta

import pytest

from src.modules.compliance import MODULE as COMPLIANCE
from src.modules.compliance import logic as comp
from src.modules.compliance.tools import list_deadlines
from src.modules.reports import MODULE as REPORTS
from src.modules.reports import logic as rep
from src.modules.reports.tools import get_daily_sales, get_item_margins
from src.modules.staff import MODULE as STAFF
from src.modules.staff import logic as staff
from src.modules.staff.tools import get_schedule, suggest_staffing


def test_contracts():
    from src.core import registry
    for m in (REPORTS, STAFF, COMPLIANCE):
        registry.validate(m)


# --- reports ---
def test_margins_from_recipe_costs(shop):
    rows = {r["name"]: r for r in rep.margins(shop)}
    cheese = rows["Large Cheese Pie"]   # 0.85 dough + 0.75*4.10 mozz + 0.6*1.15 tomato + 0.62 box
    assert cheese["cost"] == pytest.approx(0.85 + 3.075 + 0.69 + 0.62, abs=0.01)
    assert not cheese["low"]
    assert rows["Sausage & Peppers Pie"]["low"]           # 66% < 70% target


def test_sales_by_day_zero_fills(shop):
    days = rep.sales_by_day(shop, 14)
    assert len(days) == 14 and days[0]["sales"] == 0 and days[-1]["day"] == date.today()
    assert sum(d["jobs"] for d in days) == 20


def test_report_tools(shop):
    m = json.loads(get_item_margins(shop))
    assert m["items"][0]["margin_pct"] < m["items"][-1]["margin_pct"] and m["target_margin"] == 0.7
    d = json.loads(get_daily_sales(shop, 7))
    assert len(d["days"]) == 7 and d["total"] == pytest.approx(sum(x["sales"] for x in d["days"]))


# --- staff ---
def test_add_shift_rules(shop):
    dev = next(p for p in staff.team(shop) if p.name.startswith("Dev"))
    day = date.today() + timedelta(days=1)
    staff.add_shift(shop, dev.id, day, time(10), time(18))
    with pytest.raises(staff.StaffError, match="overlaps"):
        staff.add_shift(shop, dev.id, day, time(17), time(20))
    with pytest.raises(staff.StaffError):
        staff.add_shift(shop, dev.id, day, time(18), time(10))


def test_suggest_and_fill_next_week(shop):
    plans = staff.suggest(shop)
    assert len(plans) == 7 and all(1 <= p.people <= 4 for p in plans)
    nxt = staff.week_start() + timedelta(weeks=1)
    made = staff.apply_suggestion(shop, nxt)
    assert made == sum(p.people for p in plans)
    assert staff.apply_suggestion(shop, nxt) == 0           # days already filled are left alone
    grid = staff.week_grid(shop, nxt)
    assert len(grid) == 4 and sum(r["Hours"] for r in grid) == made * staff.SHIFT_HOURS


def test_staff_tools(shop):
    assert len(json.loads(get_schedule(shop, 1))["shifts"]) == 4          # seeded: whole crew today
    assert len(json.loads(suggest_staffing(shop))["days"]) == 7


# --- compliance ---
def test_compliance_tasks(shop):
    tid = comp.add(shop, "Health inspection", date.today() + timedelta(days=5))
    assert comp.tasks(shop)[0].id == tid                    # soonest first
    comp.complete(shop, tid)
    assert tid not in [t.id for t in comp.tasks(shop)]
    with pytest.raises(comp.ComplianceError):
        comp.add(shop, "  ", None)


def test_list_deadlines_tool(shop):
    d = json.loads(list_deadlines(shop, 60))
    assert [x["title"][:5] for x in d["deadlines"]] == ["Renew", "Annua"]
    assert d["deadlines"][0]["assigned_to"] == "Maria Russo"
