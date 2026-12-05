"""Orders: plain functions (no Streamlit, no LLM).

A "job" is whatever the business calls its unit of work (an order, a booking...).
Labels come from Business.config, so nothing here says "pizza".

Kitchen queue ranking (regular code, no AI):
    cook    = minutes this job takes to make (longest item + a little per extra item)
    slack   = minutes until the promised time - cook   (how much room is left)
    score   = waiting - 1.5 * slack - 0.5 * cook
Higher score = make it sooner. Waiting pushes a job up, a close promised time pushes
it up, and a big job is pushed down a bit, so a 1-slice order isn't stuck behind
a 20-pie catering order that isn't due for an hour.
"""

from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from sqlalchemy import func, select

from src.core import db, events

OPEN = ("new", "in_progress")
NEXT_STATUS = {"new": "in_progress", "in_progress": "done"}
CHANNELS = ("walk_in", "phone", "web")

EXTRA_ITEM_MINUTES = 2     # each extra item after the first adds this much
DEFAULT_STATIONS = 2       # jobs that can be worked on at once (Business.config rules.stations)
ASAP_BUFFER_MINUTES = 5    # padding on the promised time for "as soon as possible"


class OrderError(ValueError):
    """Shown to the owner as-is."""


# --- scoring -------------------------------------------------------------------------

def cook_minutes(items: list[tuple[int, int]]) -> int:
    """items = [(prep_minutes, qty), ...]. Items are made side by side, so the longest
    one sets the pace and every extra item adds a couple of minutes."""
    if not items:
        return 0
    total_qty = sum(q for _, q in items)
    return max(p for p, _ in items) + EXTRA_ITEM_MINUTES * max(0, total_qty - 1)


def priority_score(waiting: float, until_promised: float, cook: float) -> float:
    slack = until_promised - cook
    return round(waiting - 1.5 * slack - 0.5 * cook, 1)


# --- reading -------------------------------------------------------------------------

@dataclass
class QueueJob:
    id: int
    status: str
    channel: str
    customer: str
    created_at: datetime
    promised: datetime
    items: list[tuple[str, int]]          # (offering name, qty)
    cook: int
    total: float
    size: int
    score: float = 0.0
    ready_at: datetime | None = None
    started_at: datetime | None = None
    notes: list[str] = field(default_factory=list)

    @property
    def late(self) -> bool:
        return self.ready_at is not None and self.ready_at > self.promised


def stations(business_id: int) -> int:
    with db.session() as s:
        biz = s.get(db.Business, business_id)
        return int(((biz.config or {}).get("rules", {}) if biz else {}).get("stations", DEFAULT_STATIONS))


def out_of_stock_ids(business_id: int) -> set[int]:
    """Offerings marked unavailable ("86'd"), stored in Business.config["out_of_stock"]."""
    with db.session() as s:
        biz = s.get(db.Business, business_id)
        return set((biz.config or {}).get("out_of_stock", [])) if biz else set()


def menu(business_id: int) -> list[db.Offering]:
    with db.session() as s:
        return list(s.scalars(select(db.Offering).where(db.Offering.business_id == business_id)
                              .order_by(db.Offering.category, db.Offering.name)))


def customers(business_id: int) -> list[db.Person]:
    with db.session() as s:
        return list(s.scalars(select(db.Person).where(
            (db.Person.business_id == business_id) & (db.Person.role == "customer")).order_by(db.Person.name)))


def _start_times(s, business_id: int, job_ids: list[int]) -> dict[int, datetime]:
    """When each job moved to in_progress, read from the event log."""
    rows = s.execute(select(db.EventLog.payload, db.EventLog.created_at).where(
        (db.EventLog.business_id == business_id) & (db.EventLog.event_type == "job_status_changed"))).all()
    wanted = set(job_ids)
    started = {}
    for payload, at in rows:
        if payload.get("job_id") in wanted and payload.get("status") == "in_progress":
            started[payload["job_id"]] = at
    return started


def _load_jobs(s, business_id: int, where) -> list[QueueJob]:
    jobs = s.scalars(select(db.Job).where((db.Job.business_id == business_id) & where)).all()
    if not jobs:
        return []
    ids = [j.id for j in jobs]
    lines = s.execute(
        select(db.JobItem.job_id, db.Offering.name, db.Offering.prep_minutes, db.Offering.price, db.JobItem.qty)
        .join(db.Offering, db.JobItem.offering_id == db.Offering.id)
        .where(db.JobItem.job_id.in_(ids))).all()
    by_job = defaultdict(list)
    for job_id, name, prep, price, qty in lines:
        by_job[job_id].append((name, prep, price, qty))
    names = dict(s.execute(select(db.Person.id, db.Person.name).where(
        db.Person.id.in_([j.customer_id for j in jobs if j.customer_id]))).all())
    out = []
    for j in jobs:
        rows = by_job[j.id]
        cook = cook_minutes([(prep, qty) for _, prep, _, qty in rows])
        out.append(QueueJob(
            id=j.id, status=j.status, channel=j.channel,
            customer=names.get(j.customer_id, "Walk-in"),
            created_at=j.created_at,
            promised=j.scheduled_for or j.created_at + timedelta(minutes=cook + ASAP_BUFFER_MINUTES),
            items=[(name, qty) for name, _, _, qty in rows], cook=cook,
            total=round(sum(price * qty for _, _, price, qty in rows), 2),
            size=sum(qty for *_, qty in rows),
        ))
    return out


def kitchen_queue(business_id: int, now: datetime | None = None) -> list[QueueJob]:
    """Open jobs in the order they should be made, each with an estimated ready time.

    Jobs already in progress come first. New jobs are ranked by priority_score
    (saved back to Job.priority_score). Ready times come from a simple simulation:
    `stations` jobs can be worked on at once.
    """
    now = now or datetime.now()
    with db.session() as s:
        jobs = _load_jobs(s, business_id, db.Job.status.in_(OPEN))
        started = _start_times(s, business_id, [j.id for j in jobs])
        for j in jobs:
            waiting = (now - j.created_at).total_seconds() / 60
            until = (j.promised - now).total_seconds() / 60
            j.score = priority_score(waiting, until, j.cook)
            if j.status == "in_progress":
                j.started_at = started.get(j.id, min(now, j.created_at + timedelta(minutes=5)))
        for row in s.scalars(select(db.Job).where(db.Job.id.in_([j.id for j in jobs]))):
            row.priority_score = next(j.score for j in jobs if j.id == row.id)

    cooking = sorted((j for j in jobs if j.status == "in_progress"), key=lambda j: j.started_at)
    waiting_jobs = sorted((j for j in jobs if j.status == "new"), key=lambda j: (-j.score, j.created_at))
    queue = cooking + waiting_jobs
    _schedule(queue, now, stations(business_id))
    return queue


def _schedule(queue: list[QueueJob], now: datetime, n_stations: int) -> list[datetime]:
    """Set ready_at on each job (in queue order). Returns when each station is next free."""
    free_at = [now] * max(1, n_stations)
    for j in queue:
        free_at.sort()
        if j.status == "in_progress":
            j.ready_at = max(now + timedelta(minutes=1), j.started_at + timedelta(minutes=j.cook))
        else:
            j.ready_at = free_at[0] + timedelta(minutes=j.cook)
        free_at[0] = j.ready_at
    return sorted(free_at)


def estimated_wait(business_id: int, cook: int, now: datetime | None = None) -> int:
    """Minutes until a new job with this cook time would be ready, if added to the end of the queue."""
    now = now or datetime.now()
    free_at = _schedule(kitchen_queue(business_id, now), now, stations(business_id))
    return max(0, round((free_at[0] - now).total_seconds() / 60)) + cook


# --- writing -------------------------------------------------------------------------

def create_order(
    business_id: int,
    items: dict[int, int],
    channel: str = "walk_in",
    customer_id: int | None = None,
    new_customer: str | None = None,
    pickup: datetime | None = None,
    now: datetime | None = None,
) -> int:
    """Save a new job and emit job_created. items = {offering_id: qty}. Returns the job id.

    pickup=None means "as soon as possible": the promised time is the estimated wait.
    """
    now = now or datetime.now()
    items = {int(k): int(v) for k, v in items.items() if int(v) > 0}
    if not items:
        raise OrderError("Add at least one item.")
    if channel not in CHANNELS:
        raise OrderError(f"Channel must be one of {', '.join(CHANNELS)}.")
    blocked = out_of_stock_ids(business_id) & set(items)

    with db.session() as s:
        offerings = {o.id: o for o in s.scalars(select(db.Offering).where(
            (db.Offering.business_id == business_id) & db.Offering.id.in_(list(items))))}
        if missing := set(items) - set(offerings):
            raise OrderError(f"Unknown item id(s): {sorted(missing)}")
        if blocked:
            raise OrderError("Sold out right now: " + ", ".join(offerings[i].name for i in sorted(blocked)))
        cook = cook_minutes([(offerings[i].prep_minutes, q) for i, q in items.items()])

    if pickup is None:
        pickup = now + timedelta(minutes=estimated_wait(business_id, cook, now) + ASAP_BUFFER_MINUTES)
    if pickup < now:
        raise OrderError("The pickup time is in the past.")

    with db.session() as s:
        if new_customer and new_customer.strip():
            person = db.Person(business_id=business_id, role="customer", name=new_customer.strip())
            s.add(person)
            s.flush()
            customer_id = person.id
        job = db.Job(business_id=business_id, customer_id=customer_id, channel=channel,
                     status="new", scheduled_for=pickup, created_at=now)
        s.add(job)
        s.flush()
        for offering_id, qty in items.items():
            s.add(db.JobItem(business_id=business_id, job_id=job.id, offering_id=offering_id, qty=qty))
        job_id = job.id
        total = round(sum(offerings[i].price * q for i, q in items.items()), 2)

    events.emit("job_created", business_id=business_id, job_id=job_id, channel=channel,
                customer_id=customer_id, total=total, pickup=pickup.isoformat(timespec="minutes"),
                items=[{"offering_id": i, "qty": q} for i, q in items.items()])
    return job_id


def set_status(business_id: int, job_id: int, status: str) -> None:
    """Move a job along new -> in_progress -> done (or cancel it). Emits job_status_changed."""
    if status not in ("new", "in_progress", "done", "cancelled"):
        raise OrderError(f"Unknown status {status!r}")
    with db.session() as s:
        job = s.get(db.Job, job_id)
        if job is None or job.business_id != business_id:
            raise OrderError(f"No job #{job_id}")
        if job.status in ("done", "cancelled"):
            raise OrderError(f"#{job_id} is already {job.status}.")
        old, job.status = job.status, status
    events.emit("job_status_changed", business_id=business_id, job_id=job_id, old=old, status=status)


def advance(business_id: int, job_id: int) -> str:
    """Move a job to its next status. Returns the new status."""
    with db.session() as s:
        job = s.get(db.Job, job_id)
        current = job.status if job else None
    if current not in NEXT_STATUS:
        raise OrderError(f"#{job_id} can't move on from {current}.")
    set_status(business_id, job_id, NEXT_STATUS[current])
    return NEXT_STATUS[current]


def recent_done(business_id: int, limit: int = 8) -> list[QueueJob]:
    with db.session() as s:
        today = datetime.combine(date.today(), time.min)
        jobs = _load_jobs(s, business_id, db.Job.status.in_(["done", "cancelled"]) & (db.Job.created_at >= today))
    return sorted(jobs, key=lambda j: j.created_at, reverse=True)[:limit]


def sales_summary(business_id: int, days: int = 7, now: datetime | None = None) -> dict:
    """Totals for the last `days` days (today included), from jobs that weren't cancelled."""
    now = now or datetime.now()
    start = datetime.combine(now.date() - timedelta(days=max(1, days) - 1), time.min)
    with db.session() as s:
        rows = s.execute(
            select(db.Job.id, db.Job.created_at, db.Offering.name, db.JobItem.qty, db.Offering.price)
            .join(db.JobItem, db.JobItem.job_id == db.Job.id)
            .join(db.Offering, db.JobItem.offering_id == db.Offering.id)
            .where((db.Job.business_id == business_id) & (db.Job.status != "cancelled")
                   & (db.Job.created_at >= start) & (db.Job.created_at <= now))).all()
    by_day, by_item, jobs = defaultdict(float), defaultdict(lambda: [0, 0.0]), set()
    for job_id, created, name, qty, price in rows:
        jobs.add(job_id)
        by_day[created.date().isoformat()] += qty * price
        by_item[name][0] += qty
        by_item[name][1] += qty * price
    total = round(sum(by_day.values()), 2)
    top = sorted(by_item.items(), key=lambda kv: (-kv[1][0], -kv[1][1]))
    return {
        "days": days, "from": start.date().isoformat(), "to": now.date().isoformat(),
        "total_sales": total, "job_count": len(jobs),
        "average_ticket": round(total / len(jobs), 2) if jobs else 0.0,
        "sales_by_day": {d: round(v, 2) for d, v in sorted(by_day.items())},
        "top_items": [{"name": n, "qty": q, "sales": round(v, 2)} for n, (q, v) in top[:10]],
    }


def count_open(business_id: int) -> int:
    with db.session() as s:
        return s.scalar(select(func.count()).select_from(db.Job).where(
            (db.Job.business_id == business_id) & db.Job.status.in_(OPEN)))
