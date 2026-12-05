"""Customer records for one business. Plain queries, no LLM."""

from __future__ import annotations

from sqlalchemy import select

from src.core import db


def customers(business_id: int, query: str = "") -> list[db.Person]:
    """This business's customers, by name. query matches name, phone, email or notes."""
    with db.session() as s:
        rows = list(s.scalars(select(db.Person).where(
            (db.Person.business_id == business_id) & (db.Person.role == "customer")).order_by(db.Person.name)))
    q = query.strip().lower()
    if not q:
        return rows
    return [p for p in rows if any(q in (v or "").lower() for v in (p.name, p.phone, p.email, p.notes))]


def as_dict(p: db.Person) -> dict:
    return {"name": p.name, "phone": p.phone, "email": p.email, "notes": p.notes}
