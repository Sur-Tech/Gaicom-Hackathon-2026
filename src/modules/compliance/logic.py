"""Compliance: licenses, inspections and other deadlines, stored as Task rows (kind="compliance")."""

from __future__ import annotations

from datetime import date

from sqlalchemy import select

from src.core import db, events

KINDS = ["compliance", "maintenance", "general"]


class ComplianceError(ValueError):
    """Shown to the owner as-is."""


def tasks(business_id: int, status: str | None = "open", kinds: list[str] | None = None) -> list[db.Task]:
    with db.session() as s:
        q = select(db.Task).where(db.Task.business_id == business_id)
        if status:
            q = q.where(db.Task.status == status)
        if kinds:
            q = q.where(db.Task.kind.in_(kinds))
        rows = list(s.scalars(q))
    return sorted(rows, key=lambda t: (t.due_date is None, t.due_date or date.max, t.id))


def add(business_id: int, title: str, due: date | None, kind: str = "compliance", assignee_id: int | None = None) -> int:
    if not title.strip():
        raise ComplianceError("Give it a title.")
    if kind not in KINDS:
        raise ComplianceError(f"Kind must be one of {', '.join(KINDS)}.")
    with db.session() as s:
        t = db.Task(business_id=business_id, title=title.strip(), due_date=due, kind=kind,
                    assignee_id=assignee_id, status="open")
        s.add(t)
        s.flush()
        tid = t.id
    events.emit("task_added", business_id=business_id, task_id=tid, kind=kind)
    return tid


def complete(business_id: int, task_id: int) -> None:
    with db.session() as s:
        t = s.get(db.Task, task_id)
        if t is None or t.business_id != business_id:
            raise ComplianceError(f"No task #{task_id}")
        t.status = "done"
    events.emit("task_done", business_id=business_id, task_id=task_id)


def people(business_id: int) -> dict[int, str]:
    with db.session() as s:
        return dict(s.execute(select(db.Person.id, db.Person.name).where(
            (db.Person.business_id == business_id) & (db.Person.role == "staff"))).all())
