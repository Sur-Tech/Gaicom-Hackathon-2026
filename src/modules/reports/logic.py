"""Reports: plain math over the shared tables. No LLM.

Margin per item = price - cost of its recipe (Recipe.qty x Supply.unit_cost).
Items below the business's target margin (rules.target_margin, default 70%) are flagged.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta

from sqlalchemy import select

from src.core import db

DEFAULT_TARGET_MARGIN = 0.70


def target_margin(business_id: int) -> float:
    with db.session() as s:
        biz = s.get(db.Business, business_id)
        return float(((biz.config or {}).get("rules", {}) if biz else {}).get("target_margin", DEFAULT_TARGET_MARGIN))


def sales_by_day(business_id: int, days: int = 14, today: date | None = None) -> list[dict]:
    """[{day, sales, jobs}] for every day in the window, zero-filled, oldest first."""
    today = today or date.today()
    start = today - timedelta(days=days - 1)
    with db.session() as s:
        rows = s.execute(
            select(db.Job.id, db.Job.created_at, db.JobItem.qty, db.Offering.price)
            .join(db.JobItem, db.JobItem.job_id == db.Job.id)
            .join(db.Offering, db.JobItem.offering_id == db.Offering.id)
            .where((db.Job.business_id == business_id) & (db.Job.status != "cancelled")
                   & (db.Job.created_at >= datetime.combine(start, time.min)))).all()
    sales, jobs = defaultdict(float), defaultdict(set)
    for job_id, created, qty, price in rows:
        sales[created.date()] += qty * price
        jobs[created.date()].add(job_id)
    return [{"day": start + timedelta(days=i), "sales": round(sales[start + timedelta(days=i)], 2),
             "jobs": len(jobs[start + timedelta(days=i)])} for i in range(days)]


def top_items(business_id: int, days: int = 30, limit: int = 10) -> list[dict]:
    start = datetime.combine(date.today() - timedelta(days=days - 1), time.min)
    with db.session() as s:
        rows = s.execute(
            select(db.Offering.name, db.JobItem.qty, db.Offering.price)
            .join(db.JobItem, db.JobItem.offering_id == db.Offering.id)
            .join(db.Job, db.JobItem.job_id == db.Job.id)
            .where((db.Job.business_id == business_id) & (db.Job.status != "cancelled")
                   & (db.Job.created_at >= start))).all()
    agg = defaultdict(lambda: [0, 0.0])
    for name, qty, price in rows:
        agg[name][0] += qty
        agg[name][1] += qty * price
    out = [{"name": n, "qty": q, "sales": round(v, 2)} for n, (q, v) in agg.items()]
    return sorted(out, key=lambda r: (-r["qty"], -r["sales"]))[:limit]


def margins(business_id: int) -> list[dict]:
    """Every offering with its recipe cost and margin, lowest margin first."""
    target = target_margin(business_id)
    with db.session() as s:
        offerings = s.scalars(select(db.Offering).where(db.Offering.business_id == business_id)).all()
        costs = defaultdict(float)
        has_recipe = set()
        for offering_id, qty, unit_cost in s.execute(
                select(db.Recipe.offering_id, db.Recipe.qty, db.Supply.unit_cost)
                .join(db.Supply, db.Recipe.supply_id == db.Supply.id)
                .where(db.Recipe.business_id == business_id)):
            costs[offering_id] += qty * unit_cost
            has_recipe.add(offering_id)
    out = []
    for o in offerings:
        cost = round(costs[o.id], 2)
        margin = (o.price - cost) / o.price if o.price else 0.0
        out.append({"name": o.name, "category": o.category, "price": o.price, "cost": cost,
                    "profit": round(o.price - cost, 2), "margin": round(margin, 4),
                    "has_recipe": o.id in has_recipe,
                    "low": o.id in has_recipe and margin < target})
    return sorted(out, key=lambda r: r["margin"])
