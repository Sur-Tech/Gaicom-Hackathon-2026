"""Database: SQLAlchemy 2.x models + session helper (SQLite).

Every table except Business has a business_id, so one database can hold
several businesses (the pizza shop and the hair salon) side by side.

Usage:
    from src.core import db
    db.init_db()
    with db.session() as s:
        s.add(db.Offering(business_id=1, name="Cheese Pizza", price=18.5))
    # commits on success, rolls back on error
"""

from __future__ import annotations

import os
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import Path
from typing import Any, Iterator

from dotenv import load_dotenv
from sqlalchemy import JSON, Date, DateTime, ForeignKey, String, create_engine, func
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column, sessionmaker

load_dotenv()

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_URL = f"sqlite:///{(ROOT / 'data' / 'app.db').as_posix()}"


class Base(DeclarativeBase):
    type_annotation_map = {dict[str, Any]: JSON, list[Any]: JSON}


def _now() -> datetime:
    return datetime.now()


class Business(Base):
    __tablename__ = "business"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    type: Mapped[str] = mapped_column(String(50))  # e.g. "pizza_shop", "hair_salon"
    # {"enabled_modules": [...], "labels": {...}, "rules": {"auto_approve_limit": 50}}
    config: Mapped[dict[str, Any]] = mapped_column(default=dict)


class Offering(Base):
    """Something the business sells: a menu item, a haircut, a repair."""
    __tablename__ = "offering"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    price: Mapped[float] = mapped_column(default=0.0)
    prep_minutes: Mapped[int] = mapped_column(default=0)
    category: Mapped[str | None] = mapped_column(String(60))


class Person(Base):
    __tablename__ = "person"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    role: Mapped[str] = mapped_column(String(20))  # customer / staff / supplier
    phone: Mapped[str | None] = mapped_column(String(40))
    email: Mapped[str | None] = mapped_column(String(120))
    notes: Mapped[str | None]


class Supply(Base):
    """Something the business uses up: dough, boxes, shampoo."""
    __tablename__ = "supply"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    name: Mapped[str] = mapped_column(String(120))
    unit: Mapped[str] = mapped_column(String(30))
    qty_on_hand: Mapped[float] = mapped_column(default=0.0)
    reorder_point: Mapped[float] = mapped_column(default=0.0)
    reorder_qty: Mapped[float] = mapped_column(default=0.0)
    supplier_id: Mapped[int | None] = mapped_column(ForeignKey("person.id"))
    unit_cost: Mapped[float] = mapped_column(default=0.0)


class Recipe(Base):
    """How much of a supply one offering uses up."""
    __tablename__ = "recipe"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    offering_id: Mapped[int] = mapped_column(ForeignKey("offering.id"))
    supply_id: Mapped[int] = mapped_column(ForeignKey("supply.id"))
    qty: Mapped[float]


class Job(Base):
    """Any unit of customer work: a pizza order, a haircut booking, a repair visit."""
    __tablename__ = "job"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("person.id"))
    channel: Mapped[str] = mapped_column(String(20), default="walk_in")  # web / phone / walk_in
    status: Mapped[str] = mapped_column(String(20), default="new")  # new / in_progress / done / cancelled
    scheduled_for: Mapped[datetime | None] = mapped_column(DateTime)
    priority_score: Mapped[float] = mapped_column(default=0.0)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class JobItem(Base):
    __tablename__ = "job_item"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    job_id: Mapped[int] = mapped_column(ForeignKey("job.id"), index=True)
    offering_id: Mapped[int] = mapped_column(ForeignKey("offering.id"))
    qty: Mapped[int] = mapped_column(default=1)


class Money(Base):
    """Money in (sales) or out (bills)."""
    __tablename__ = "money"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    direction: Mapped[str] = mapped_column(String(3))  # in / out
    amount: Mapped[float]
    due_date: Mapped[date | None] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(20), default="unpaid")  # unpaid / paid
    category: Mapped[str | None] = mapped_column(String(60))
    vendor: Mapped[str | None] = mapped_column(String(120))
    source_file: Mapped[str | None] = mapped_column(String(255))


class Task(Base):
    __tablename__ = "task"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    due_date: Mapped[date | None] = mapped_column(Date)
    assignee_id: Mapped[int | None] = mapped_column(ForeignKey("person.id"))
    status: Mapped[str] = mapped_column(String(20), default="open")  # open / done
    kind: Mapped[str] = mapped_column(String(20), default="general")  # general / compliance / maintenance


class Shift(Base):
    __tablename__ = "shift"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    staff_id: Mapped[int] = mapped_column(ForeignKey("person.id"))
    start: Mapped[datetime] = mapped_column(DateTime)
    end: Mapped[datetime] = mapped_column(DateTime)


class Approval(Base):
    __tablename__ = "approval"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    module: Mapped[str] = mapped_column(String(40))
    action_type: Mapped[str] = mapped_column(String(60))
    payload: Mapped[dict[str, Any]] = mapped_column(default=dict)
    summary: Mapped[str]
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending / approved / rejected / done
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now)


class Automation(Base):
    __tablename__ = "automation"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int] = mapped_column(ForeignKey("business.id"), index=True)
    description: Mapped[str]  # the owner's own words
    trigger: Mapped[str] = mapped_column(String(80))
    conditions: Mapped[dict[str, Any]] = mapped_column(default=dict)
    action: Mapped[dict[str, Any]] = mapped_column(default=dict)
    enabled: Mapped[bool] = mapped_column(default=True)


class EventLog(Base):
    __tablename__ = "event_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    business_id: Mapped[int | None] = mapped_column(ForeignKey("business.id"), index=True)
    event_type: Mapped[str] = mapped_column(String(80))
    payload: Mapped[dict[str, Any]] = mapped_column(default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=_now, server_default=func.now())


# --- engine + session helper -------------------------------------------------

engine = None
SessionLocal = sessionmaker(expire_on_commit=False)


def configure(url: str | None = None) -> None:
    """Point the app at a database. Tests call configure("sqlite://") for in-memory."""
    global engine
    url = url or os.getenv("DATABASE_URL") or DEFAULT_URL
    if url.startswith("sqlite:///"):  # file database: make sure its folder exists
        Path(url.removeprefix("sqlite:///")).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(url)
    SessionLocal.configure(bind=engine)


def init_db() -> None:
    """Create any missing tables."""
    if engine is None:
        configure()
    Base.metadata.create_all(engine)


def reset_db() -> None:
    """Drop and recreate every table (used by seed scripts and tests)."""
    if engine is None:
        configure()
    Base.metadata.drop_all(engine)
    Base.metadata.create_all(engine)


@contextmanager
def session() -> Iterator[Session]:
    """A session that commits when the block ends, or rolls back on error."""
    if engine is None:
        configure()
    s = SessionLocal()
    try:
        yield s
        s.commit()
    except Exception:
        s.rollback()
        raise
    finally:
        s.close()
