"""Staff: shifts and a staffing suggestion from job volume by weekday. Plain code, no LLM.

Suggestion: average jobs per weekday (from history) / jobs one person can handle in a shift
(rules.jobs_per_staff, default 6) -> people needed, at least 1, at most the whole team.
Shifts are centered on that weekday's busiest hour.
"""

from __future__ import annotations

import math
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from sqlalchemy import select

from src.core import db, events

DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
DEFAULT_JOBS_PER_STAFF = 6
SHIFT_HOURS = 8


class StaffError(ValueError):
    """Shown to the owner as-is."""


def team(business_id: int) -> list[db.Person]:
    with db.session() as s:
        return list(s.scalars(select(db.Person).where(
            (db.Person.business_id == business_id) & (db.Person.role == "staff")).order_by(db.Person.id)))


def week_start(d: date | None = None) -> date:
    d = d or date.today()
    return d - timedelta(days=d.weekday())


def shifts(business_id: int, start: date, days: int = 7) -> list[db.Shift]:
    with db.session() as s:
        return list(s.scalars(select(db.Shift).where(
            (db.Shift.business_id == business_id)
            & (db.Shift.start >= datetime.combine(start, time.min))
            & (db.Shift.start < datetime.combine(start + timedelta(days=days), time.min))).order_by(db.Shift.start)))


def _fmt(t: datetime) -> str:
    return t.strftime("%I:%M%p").lstrip("0").replace(":00", "").lower().replace("am", "a").replace("pm", "p")


def week_grid(business_id: int, start: date) -> list[dict]:
    """One row per staff member, one column per day: '10a–6p' or ''."""
    people = team(business_id)
    by = defaultdict(list)
    for sh in shifts(business_id, start):
        by[(sh.staff_id, sh.start.date())].append(f"{_fmt(sh.start)}–{_fmt(sh.end)}")
    rows = []
    for p in people:
        row = {"Name": p.name}
        hours = 0.0
        for i, label in enumerate(DAYS):
            d = start + timedelta(days=i)
            row[f"{label} {d.day}"] = ", ".join(by[(p.id, d)])
        for sh in shifts(business_id, start):
            if sh.staff_id == p.id:
                hours += (sh.end - sh.start).total_seconds() / 3600
        row["Hours"] = round(hours, 1)
        rows.append(row)
    return rows


def add_shift(business_id: int, staff_id: int, day: date, start: time, end: time) -> int:
    s_dt, e_dt = datetime.combine(day, start), datetime.combine(day, end)
    if e_dt <= s_dt:
        raise StaffError("The shift has to end after it starts.")
    with db.session() as s:
        clash = s.scalar(select(db.Shift).where(
            (db.Shift.business_id == business_id) & (db.Shift.staff_id == staff_id)
            & (db.Shift.start < e_dt) & (db.Shift.end > s_dt)))
        if clash:
            raise StaffError("That overlaps a shift they already have.")
        sh = db.Shift(business_id=business_id, staff_id=staff_id, start=s_dt, end=e_dt)
        s.add(sh)
        s.flush()
        sid = sh.id
    events.emit("shift_added", business_id=business_id, shift_id=sid, staff_id=staff_id)
    return sid


def clear_day(business_id: int, day: date) -> int:
    with db.session() as s:
        rows = s.scalars(select(db.Shift).where(
            (db.Shift.business_id == business_id)
            & (db.Shift.start >= datetime.combine(day, time.min))
            & (db.Shift.start < datetime.combine(day + timedelta(days=1), time.min)))).all()
        for r in rows:
            s.delete(r)
        return len(rows)


@dataclass
class DayPlan:
    weekday: str
    avg_jobs: float
    busiest_hour: int | None
    people: int
    shift_start: int
    shift_end: int


def demand(business_id: int, weeks: int = 4, today: date | None = None) -> dict[int, tuple[float, int | None]]:
    """{weekday 0-6: (average jobs that weekday, busiest hour)} over the last `weeks` weeks."""
    today = today or date.today()
    start = datetime.combine(today - timedelta(days=7 * weeks), time.min)
    with db.session() as s:
        created = s.scalars(select(db.Job.created_at).where(
            (db.Job.business_id == business_id) & (db.Job.status != "cancelled") & (db.Job.created_at >= start))).all()
    per_day = Counter(c.date() for c in created)
    hours = defaultdict(Counter)
    for c in created:
        hours[c.weekday()][c.hour] += 1
    seen_days = defaultdict(set)
    for d in per_day:
        seen_days[d.weekday()].add(d)
    out = {}
    for wd in range(7):
        n_days = max(1, len(seen_days[wd]))
        total = sum(v for d, v in per_day.items() if d.weekday() == wd)
        out[wd] = (round(total / n_days, 1), hours[wd].most_common(1)[0][0] if hours[wd] else None)
    return out


def suggest(business_id: int, today: date | None = None) -> list[DayPlan]:
    with db.session() as s:
        biz = s.get(db.Business, business_id)
        per = float((biz.config or {}).get("rules", {}).get("jobs_per_staff", DEFAULT_JOBS_PER_STAFF))
    size = max(1, len(team(business_id)))
    plans = []
    for wd, (avg, peak) in demand(business_id, today=today).items():
        people = max(1, min(size, math.ceil(avg / per))) if avg else 1
        center = peak if peak is not None else 15
        start = min(max(8, center - SHIFT_HOURS // 2), 24 - SHIFT_HOURS)
        plans.append(DayPlan(DAYS[wd], avg, peak, people, start, start + SHIFT_HOURS))
    return plans


def apply_suggestion(business_id: int, start: date) -> int:
    """Fill the week starting `start` with the suggested shifts, rotating who works.
    Past days and days that already have shifts are left alone. Returns shifts created."""
    people = team(business_id)
    if not people:
        raise StaffError("Add staff first.")
    existing = {sh.start.date() for sh in shifts(business_id, start)}
    made, rot = 0, 0
    for i, plan in enumerate(suggest(business_id)):
        day = start + timedelta(days=i)
        if day in existing or day < date.today():
            continue
        for _ in range(plan.people):
            p = people[rot % len(people)]
            rot += 1
            add_shift(business_id, p.id, day, time(plan.shift_start), time(plan.shift_end))
            made += 1
    return made
