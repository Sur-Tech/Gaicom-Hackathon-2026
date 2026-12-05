"""Seed a realistic (fictional) Millburn, NJ pizza shop.

Run:  uv run python -m src.seed.pizza_shop
Safe to re-run: it deletes the old copy of this business first.
Dates are relative to today, so the command center always has fresh numbers.
"""

from __future__ import annotations

import random
from datetime import date, datetime, time, timedelta

from sqlalchemy import select

from src.core import db
from src.seed.common import ALL_MODULES, wipe_business

NAME = "Millburn Slice House"

CONFIG = {
    "enabled_modules": ALL_MODULES,
    "labels": {
        "job": "Order", "jobs": "Orders",
        "offering": "Menu item", "offerings": "Menu",
        "supply": "Ingredient", "supplies": "Ingredients",
        "customer": "Customer", "staff": "Crew",
    },
    "rules": {"auto_approve_limit": 50.0, "currency": "USD"},
    "owner_name": "Maria Russo",
    "town": "Millburn, NJ",
    "address": "Millburn Ave, Millburn, NJ 07041",
    "hours": {"mon-thu": "11:00-21:00", "fri-sat": "11:00-22:30", "sun": "12:00-20:00"},
}

SUPPLIERS = [
    # name, phone, email, notes
    ("Jake's Restaurant Supply", "973-555-0140", "orders@jakessupply.example.com",
     "Dry goods, dairy, meats, packaging. Delivers Tue/Fri. Net 15."),
    ("Garden State Fresh Produce", "973-555-0177", "sales@gsfresh.example.com",
     "Produce. Delivers Mon/Wed/Fri before 9am. Net 7."),
]

# name, unit, on_hand, reorder_point, reorder_qty, supplier_index, unit_cost
SUPPLIES = [
    ("Pizza dough ball (16 in)", "each", 64, 40, 120, 0, 0.85),
    ("Whole-milk mozzarella", "lb", 22, 30, 60, 0, 4.10),   # below reorder point
    ("Crushed tomatoes", "lb", 48, 25, 60, 0, 1.15),
    ("Pepperoni", "lb", 9, 6, 15, 0, 6.40),
    ("Italian sausage", "lb", 7, 5, 12, 0, 5.25),
    ("Mushrooms", "lb", 6, 4, 10, 1, 3.20),
    ("Green peppers", "lb", 3, 4, 10, 1, 2.10),              # below reorder point
    ("Onions", "lb", 12, 5, 20, 1, 0.95),
    ("Fresh basil", "bunch", 5, 3, 8, 1, 1.75),
    ("Ricotta", "lb", 6, 4, 10, 0, 3.60),
    ("Chicken cutlets", "lb", 11, 8, 20, 0, 4.75),
    ("Romaine", "head", 8, 6, 18, 1, 1.40),
    ("Parmesan", "lb", 4, 2, 5, 0, 9.80),
    ("Pizza boxes (16 in)", "each", 35, 50, 200, 0, 0.62),  # below reorder point
    ("To-go containers", "each", 140, 60, 250, 0, 0.28),
]

# name, price, prep_minutes, category, {supply_name: qty per item}
MENU = [
    ("Large Cheese Pie", 18.50, 14, "Pizza",
     {"Pizza dough ball (16 in)": 1, "Whole-milk mozzarella": 0.75, "Crushed tomatoes": 0.6, "Pizza boxes (16 in)": 1}),
    ("Large Pepperoni Pie", 21.50, 15, "Pizza",
     {"Pizza dough ball (16 in)": 1, "Whole-milk mozzarella": 0.75, "Crushed tomatoes": 0.6, "Pepperoni": 0.3, "Pizza boxes (16 in)": 1}),
    ("Margherita Pie", 20.00, 14, "Pizza",
     {"Pizza dough ball (16 in)": 1, "Whole-milk mozzarella": 0.6, "Crushed tomatoes": 0.6, "Fresh basil": 0.25, "Pizza boxes (16 in)": 1}),
    ("Sausage & Peppers Pie", 23.00, 16, "Pizza",
     {"Pizza dough ball (16 in)": 1, "Whole-milk mozzarella": 0.75, "Crushed tomatoes": 0.6, "Italian sausage": 0.35, "Green peppers": 0.25, "Onions": 0.15, "Pizza boxes (16 in)": 1}),
    ("Garden Veggie Pie", 22.00, 16, "Pizza",
     {"Pizza dough ball (16 in)": 1, "Whole-milk mozzarella": 0.7, "Crushed tomatoes": 0.6, "Mushrooms": 0.25, "Green peppers": 0.2, "Onions": 0.15, "Pizza boxes (16 in)": 1}),
    ("White Pie", 22.50, 15, "Pizza",
     {"Pizza dough ball (16 in)": 1, "Whole-milk mozzarella": 0.6, "Ricotta": 0.4, "Parmesan": 0.05, "Pizza boxes (16 in)": 1}),
    ("Cheese Slice", 3.75, 4, "Slices",
     {"Pizza dough ball (16 in)": 0.125, "Whole-milk mozzarella": 0.1, "Crushed tomatoes": 0.075}),
    ("Pepperoni Slice", 4.25, 4, "Slices",
     {"Pizza dough ball (16 in)": 0.125, "Whole-milk mozzarella": 0.1, "Crushed tomatoes": 0.075, "Pepperoni": 0.04}),
    ("Garlic Knots (6)", 5.50, 8, "Sides",
     {"Pizza dough ball (16 in)": 0.33, "Parmesan": 0.02, "To-go containers": 1}),
    ("Chicken Parm Hero", 13.50, 12, "Heroes",
     {"Chicken cutlets": 0.4, "Whole-milk mozzarella": 0.2, "Crushed tomatoes": 0.2, "To-go containers": 1}),
    ("Caesar Salad", 10.50, 6, "Salads",
     {"Romaine": 1, "Parmesan": 0.05, "To-go containers": 1}),
    ("Chicken Caesar Salad", 14.00, 9, "Salads",
     {"Romaine": 1, "Parmesan": 0.05, "Chicken cutlets": 0.3, "To-go containers": 1}),
]

# name, phone, email, notes
STAFF = [
    ("Maria Russo", "973-555-0101", "maria@sliceshouse.example.com", "Owner / manager. Food safety certified."),
    ("Dev Patel", "973-555-0102", None, "Lead pizza maker. Open-close weekdays."),
    ("Kayla Brooks", "973-555-0103", None, "Counter + phones. Part-time, after school and weekends."),
    ("Luis Ortega", "973-555-0104", None, "Delivery driver. Own car, evenings."),
]

CUSTOMERS = [
    ("Sarah Klein", "973-555-0201", "sarah.k@example.com", "Every Friday, large pepperoni. Delivery."),
    ("Tom Nguyen", "973-555-0202", "tnguyen@example.com", None),
    ("Priya Shah", "973-555-0203", "priya.shah@example.com", "Vegetarian."),
    ("Mike DeLuca", "973-555-0204", None, "Orders for the high school booster club."),
    ("Jenna Walsh", "973-555-0205", "jwalsh@example.com", "Gluten-sensitive; asks about crust."),
    ("Robert Chen", "973-555-0206", "rchen@example.com", None),
    ("Alicia Gomez", "973-555-0207", None, "Prefers pickup."),
    ("David Frank", "973-555-0208", "dfrank@example.com", "Office lunch orders, Short Hills."),
    ("Emily Rossi", "973-555-0209", "emily.rossi@example.com", None),
    ("Chris Murphy", "973-555-0210", None, "Late-night slices on weekends."),
]

# Orders as (days_ago, hour, customer_index or None for walk-in, channel, [(menu_index, qty)])
ORDERS = [
    (6, 12, 7, "phone", [(0, 2), (1, 2), (10, 2)]),
    (6, 18, 0, "web", [(1, 1), (8, 1)]),
    (5, 13, None, "walk_in", [(6, 2), (7, 1)]),
    (5, 19, 2, "web", [(4, 1), (10, 1)]),
    (4, 17, 3, "phone", [(0, 4), (1, 4), (8, 3)]),
    (4, 20, 9, "walk_in", [(7, 3)]),
    (3, 12, 5, "web", [(9, 1), (11, 1)]),
    (3, 18, 4, "phone", [(2, 1), (10, 1)]),
    (2, 12, None, "walk_in", [(6, 1), (8, 1)]),
    (2, 19, 6, "phone", [(3, 1), (5, 1)]),
    (1, 13, 7, "web", [(9, 3), (11, 2), (8, 2)]),
    (1, 18, 0, "web", [(1, 1), (8, 1)]),
    (1, 21, 9, "walk_in", [(6, 2), (7, 2)]),
    (0, 11, None, "walk_in", [(6, 1), (7, 1)]),
    (0, 12, 1, "phone", [(9, 1)]),
    (0, 12, 8, "web", [(2, 1), (8, 1)]),
    (0, 13, 2, "web", [(4, 1), (11, 1)]),
    (0, 17, 5, "phone", [(0, 1), (1, 1)]),
    (0, 18, 3, "phone", [(0, 3), (8, 2)]),
    (0, 19, 0, "web", [(1, 1), (8, 1)]),
]

# vendor, amount, due_in_days, category
BILLS = [
    ("Jake's Restaurant Supply", 642.80, 3, "supplies"),
    ("Garden State Fresh Produce", 186.45, 1, "produce"),
    ("Electric & gas utility", 412.17, 9, "utilities"),
]

# title, due_in_days, assignee staff index
COMPLIANCE = [
    ("Renew Millburn Township retail food establishment license", 12, 0),
    ("Annual fire extinguisher inspection and tag", 25, 1),
]


def _order_time(days_ago: int, hour: int, minute: int, now: datetime) -> datetime:
    """Past days use the clock hour. Today's orders are placed relative to *now*
    (the 19:00 order is a few minutes old, the 18:00 one ~40), so a demo at any hour
    has fresh, open orders."""
    if days_ago > 0:
        return datetime.combine(now.date() - timedelta(days=days_ago), time(hour, minute))
    placed = now - timedelta(minutes=(19 - hour) * 35 + minute % 10)
    return max(placed, datetime.combine(now.date(), time(0, 1)))


def _status_for(created: datetime, now: datetime) -> str:
    age_minutes = (now - created).total_seconds() / 60
    if age_minutes > 45:
        return "done"
    return "in_progress" if age_minutes > 15 else "new"


def seed() -> int:
    """Create the pizza shop. Returns its business id."""
    db.init_db()
    wipe_business(NAME)
    today = date.today()
    now = datetime.now()
    rng = random.Random(7)

    with db.session() as s:
        biz = db.Business(name=NAME, type="pizza_shop", config=CONFIG)
        s.add(biz)
        s.flush()
        bid = biz.id

        suppliers = [db.Person(business_id=bid, role="supplier", name=n, phone=p, email=e, notes=no)
                     for n, p, e, no in SUPPLIERS]
        staff = [db.Person(business_id=bid, role="staff", name=n, phone=p, email=e, notes=no)
                 for n, p, e, no in STAFF]
        customers = [db.Person(business_id=bid, role="customer", name=n, phone=p, email=e, notes=no)
                     for n, p, e, no in CUSTOMERS]
        s.add_all(suppliers + staff + customers)
        s.flush()

        supplies = {}
        for name, unit, on_hand, rp, rq, sup_i, cost in SUPPLIES:
            sup = db.Supply(business_id=bid, name=name, unit=unit, qty_on_hand=on_hand,
                            reorder_point=rp, reorder_qty=rq, supplier_id=suppliers[sup_i].id,
                            unit_cost=cost)
            s.add(sup)
            supplies[name] = sup
        s.flush()

        offerings = []
        for name, price, prep, cat, recipe in MENU:
            off = db.Offering(business_id=bid, name=name, price=price, prep_minutes=prep, category=cat)
            s.add(off)
            s.flush()
            offerings.append(off)
            for supply_name, qty in recipe.items():
                s.add(db.Recipe(business_id=bid, offering_id=off.id,
                                supply_id=supplies[supply_name].id, qty=qty))

        for days_ago, hour, cust_i, channel, items in ORDERS:
            created = _order_time(days_ago, hour, rng.randint(0, 59), now)
            job = db.Job(
                business_id=bid,
                customer_id=customers[cust_i].id if cust_i is not None else None,
                channel=channel,
                status=_status_for(created, now),
                scheduled_for=created + timedelta(minutes=30),
                created_at=created,
            )
            s.add(job)
            s.flush()
            for menu_i, qty in items:
                s.add(db.JobItem(business_id=bid, job_id=job.id, offering_id=offerings[menu_i].id, qty=qty))

        for vendor, amount, due_in, category in BILLS:
            s.add(db.Money(business_id=bid, direction="out", amount=amount, status="unpaid",
                           due_date=today + timedelta(days=due_in), category=category, vendor=vendor))

        for title, due_in, staff_i in COMPLIANCE:
            s.add(db.Task(business_id=bid, title=title, kind="compliance", status="open",
                          due_date=today + timedelta(days=due_in), assignee_id=staff[staff_i].id))

        # Two things waiting for the owner, so the approvals inbox isn't empty in a demo.
        # (Same payload shape the inventory and bills modules create.)
        mozz = supplies["Whole-milk mozzarella"]
        cost = round(mozz.reorder_qty * mozz.unit_cost, 2)
        s.add(db.Approval(
            business_id=bid, module="inventory", action_type="reorder",
            summary=f"Reorder {mozz.reorder_qty:g} lb whole-milk mozzarella from {SUPPLIERS[0][0]}",
            payload={
                "supplier_id": suppliers[0].id, "supplier": SUPPLIERS[0][0], "email_to": SUPPLIERS[0][2],
                "subject": "Order request: Whole-milk mozzarella",
                "message": (f"Hi Jake's team,\n\nCould you add {mozz.reorder_qty:g} lb of whole-milk mozzarella "
                            "to our next delivery? We're running low ahead of the weekend.\n\n"
                            "Please confirm the delivery day and total. Thanks!\n\nMaria Russo\n" + NAME),
                "lines": [{"supply_id": mozz.id, "name": mozz.name, "qty": mozz.reorder_qty, "unit": mozz.unit,
                           "unit_cost": mozz.unit_cost, "cost": cost}],
                "amount": cost},
            created_at=now - timedelta(minutes=25)))
        produce_bill = s.scalar(select(db.Money).where(
            (db.Money.business_id == bid) & (db.Money.vendor == BILLS[1][0])))
        s.add(db.Approval(
            business_id=bid, module="bills", action_type="pay_bill",
            summary=f"Pay {BILLS[1][0]} invoice",
            payload={"money_id": produce_bill.id, "vendor": BILLS[1][0], "amount": BILLS[1][1]},
            created_at=now - timedelta(hours=2)))

        # Today's crew schedule.
        for person, (start_h, end_h) in zip(staff, [(10, 18), (10, 18), (15, 21), (16, 22)]):
            s.add(db.Shift(business_id=bid, staff_id=person.id,
                           start=datetime.combine(today, time(start_h)),
                           end=datetime.combine(today, time(end_h))))
    return bid


if __name__ == "__main__":
    bid = seed()
    print(f"Seeded '{NAME}' (business_id={bid}) into {db.engine.url}")
