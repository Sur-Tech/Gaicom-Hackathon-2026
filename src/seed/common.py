"""Helpers shared by the seed scripts."""

from __future__ import annotations

from sqlalchemy import delete, select

from src.core import db

# Delete children before parents so foreign keys stay happy.
_TABLES_BY_DEPENDENCY = [
    db.JobItem, db.Recipe, db.Shift, db.Task, db.Job, db.Supply, db.Money,
    db.Approval, db.Automation, db.EventLog, db.Offering, db.Person,
]

ALL_MODULES = [
    "onboarding", "orders", "inventory", "bills", "staff",
    "customers", "reports", "compliance", "automations",
]


def wipe_business(name: str) -> None:
    """Remove a business and all of its rows, so a seed can be re-run safely."""
    with db.session() as s:
        ids = s.scalars(select(db.Business.id).where(db.Business.name == name)).all()
        if not ids:
            return
        for model in _TABLES_BY_DEPENDENCY:
            s.execute(delete(model).where(model.business_id.in_(ids)))
        s.execute(delete(db.Business).where(db.Business.id.in_(ids)))
