"""Automations: the owner writes a rule in English; the AI turns it into a small JSON rule
using ONLY the pieces below; code checks it, explains it back, saves it and runs it.

Stored in the Automation table:
    trigger:    "weekly:fri,mon@14:00" | "daily@09:00" | "event:supply_low" | "manual"
    conditions: {"all": [ {type...}, ... ]}       (empty list = always)
    action:     {"type": "draft_reorder" | "create_task" | "pay_bills_due", ...}

Actions never touch other modules directly: they emit events (reorder_requested,
pay_bills_requested) or write a Task. Money still goes through approvals.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta

from sqlalchemy import func, select

from src.core import db, events
from src.core.llm import LLMError, ask

DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
DAY_NAMES = dict(zip(DAYS, ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]))
EVENTS = {"supply_low": "a supply drops to its reorder point", "job_created": "a new order/job comes in",
          "bill_added": "a new bill is added"}
CONDITIONS = {
    "supply_below": "a named supply is below a quantity: {supply, qty}",
    "any_supply_low": "anything is at or below its reorder point: {}",
    "open_jobs_above": "more than N open orders/jobs: {count}",
    "bills_due_within": "an unpaid bill is due within N days: {days}",
    "sales_today_below": "today's sales so far are below an amount: {amount}",
}
ACTIONS = {
    "draft_reorder": "draft a reorder into the approvals inbox: {supplier (optional), supplies (optional list)}",
    "create_task": "add a to-do for the owner: {title}",
    "pay_bills_due": "request approval to pay unpaid bills due within N days: {days}",
}


class AutomationError(ValueError):
    """Shown to the owner as-is."""


@dataclass
class Rule:
    trigger: str
    conditions: list[dict]
    action: dict

    def as_dict(self) -> dict:
        return {"trigger": self.trigger, "conditions": self.conditions, "action": self.action}


@dataclass
class RunResult:
    met: bool
    checks: list[tuple[bool, str]] = field(default_factory=list)
    did: str = ""


# --- context the AI and the validator both use ---------------------------------------

def _catalog(business_id: int) -> dict:
    with db.session() as s:
        biz = s.get(db.Business, business_id)
        supplies = s.execute(select(db.Supply.name, db.Supply.unit).where(db.Supply.business_id == business_id)).all()
        suppliers = s.execute(select(db.Person.id, db.Person.name, db.Person.notes).where(
            (db.Person.business_id == business_id) & (db.Person.role == "supplier"))).all()
    return {
        "labels": (biz.config or {}).get("labels", {}),
        "supplies": {n: u for n, u in supplies},
        "suppliers": {n: (i, notes or "") for i, n, notes in suppliers},
    }


# --- English -> rule (AI) ------------------------------------------------------------

def _json_from(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.DOTALL)
    if not m:
        raise LLMError("The AI didn't return a rule. Try rewording it.")
    return json.loads(m.group(0))


def parse_rule(business_id: int, text: str) -> Rule:
    """Turn the owner's sentence into a Rule (AI, smart model), then validate it with code."""
    if not text.strip():
        raise AutomationError("Type a rule first.")
    cat = _catalog(business_id)
    supplies = "\n".join(f"- {n} (unit: {u})" for n, u in cat["supplies"].items())
    suppliers = "\n".join(f"- {n}: {notes}" for n, (_, notes) in cat["suppliers"].items())
    prompt = f"""Turn the business owner's automation rule into JSON.

Owner's rule: "{text.strip()}"

You may ONLY use these building blocks.
TRIGGER (string), one of:
- "weekly:<days>@HH:MM"  days = comma list of {",".join(DAYS)}   e.g. "weekly:fri@14:00"
- "daily@HH:MM"          24-hour clock
- "event:<name>"         name one of: {", ".join(f"{k} ({v})" for k, v in EVENTS.items())}
- "manual"               only when run by hand
CONDITIONS (list, all must be true; [] = always):
{chr(10).join(f'- {{"type": "{k}", ...}}  {v}' for k, v in CONDITIONS.items())}
ACTION (exactly one):
{chr(10).join(f'- {{"type": "{k}", ...}}  {v}' for k, v in ACTIONS.items())}

Supply names (use the exact spelling; convert quantities to the listed unit):
{supplies}
Suppliers (exact spelling; pick the one whose description fits, e.g. "the dairy supplier"):
{suppliers}

Answer with JSON only:
{{"ok": true, "trigger": "...", "conditions": [...], "action": {{...}}}}
or, if the rule needs something not in the building blocks:
{{"ok": false, "reason": "<one short sentence for the owner>"}}"""
    data = _json_from(ask(prompt, model="smart"))
    if not data.get("ok", True):
        raise AutomationError(data.get("reason") or "I can't do that one yet.")
    return validate(business_id, data)


def validate(business_id: int, data: dict) -> Rule:
    """Check every part against the allowed building blocks and this business's real names."""
    cat = _catalog(business_id)
    by_lower = {n.lower(): n for n in cat["supplies"]}
    suppliers_lower = {n.lower(): n for n in cat["suppliers"]}

    trigger = str(data.get("trigger", "")).strip().lower()
    if m := re.fullmatch(r"weekly:([a-z,]+)@(\d{1,2}):(\d{2})", trigger):
        days = [d for d in m.group(1).split(",") if d]
        if not days or any(d not in DAYS for d in days):
            raise AutomationError(f"Unknown day in '{trigger}'.")
        trigger = f"weekly:{','.join(sorted(set(days), key=DAYS.index))}@{int(m.group(2)):02d}:{m.group(3)}"
        _check_time(m.group(2), m.group(3))
    elif m := re.fullmatch(r"daily@(\d{1,2}):(\d{2})", trigger):
        _check_time(m.group(1), m.group(2))
        trigger = f"daily@{int(m.group(1)):02d}:{m.group(2)}"
    elif m := re.fullmatch(r"event:([a-z_]+)", trigger):
        if m.group(1) not in EVENTS:
            raise AutomationError(f"I can't watch for '{m.group(1)}' yet.")
    elif trigger != "manual":
        raise AutomationError(f"I don't understand the timing '{trigger}'.")

    conditions = []
    for c in data.get("conditions") or []:
        kind = c.get("type")
        if kind not in CONDITIONS:
            raise AutomationError(f"I can't check '{kind}' yet.")
        if kind == "supply_below":
            name = by_lower.get(str(c.get("supply", "")).lower())
            if not name:
                raise AutomationError(f"I don't know a supply called '{c.get('supply')}'.")
            conditions.append({"type": kind, "supply": name, "qty": _num(c.get("qty"), "quantity")})
        elif kind == "any_supply_low":
            conditions.append({"type": kind})
        elif kind == "open_jobs_above":
            conditions.append({"type": kind, "count": int(_num(c.get("count"), "count"))})
        elif kind == "bills_due_within":
            conditions.append({"type": kind, "days": int(_num(c.get("days"), "days"))})
        elif kind == "sales_today_below":
            conditions.append({"type": kind, "amount": _num(c.get("amount"), "amount")})

    a = data.get("action") or {}
    kind = a.get("type")
    if kind not in ACTIONS:
        raise AutomationError(f"I can't do '{kind}' yet. I can: {', '.join(ACTIONS)}.")
    if kind == "draft_reorder":
        action = {"type": kind}
        if a.get("supplier"):
            sup = suppliers_lower.get(str(a["supplier"]).lower())
            if not sup:
                raise AutomationError(f"I don't know a supplier called '{a['supplier']}'.")
            action["supplier"] = sup
        names = []
        for n in a.get("supplies") or []:
            if str(n).lower() not in by_lower:
                raise AutomationError(f"I don't know a supply called '{n}'.")
            names.append(by_lower[str(n).lower()])
        if names:
            action["supplies"] = names
    elif kind == "create_task":
        title = str(a.get("title", "")).strip()
        if not title:
            raise AutomationError("The to-do needs a title.")
        action = {"type": kind, "title": title[:200]}
    else:
        action = {"type": kind, "days": int(_num(a.get("days", 7), "days"))}
    return Rule(trigger, conditions, action)


def _check_time(h, m) -> None:
    if not (0 <= int(h) <= 23 and 0 <= int(m) <= 59):
        raise AutomationError(f"{h}:{m} isn't a real time.")


def _num(value, what: str) -> float:
    try:
        n = float(value)
    except (TypeError, ValueError):
        raise AutomationError(f"The {what} must be a number.") from None
    if n < 0:
        raise AutomationError(f"The {what} can't be negative.")
    return n


# --- rule -> plain English (code, no AI) ---------------------------------------------

def _clock(hhmm: str) -> str:
    t = datetime.strptime(hhmm, "%H:%M")
    return t.strftime("%I:%M %p").lstrip("0").replace(":00 ", " ")


def describe_trigger(trigger: str, labels: dict | None = None) -> str:
    labels = labels or {}
    if trigger.startswith("weekly:"):
        days, hhmm = trigger[7:].split("@")
        names = [DAY_NAMES[d] for d in days.split(",")]
        day_txt = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
        return f"Every {day_txt} at {_clock(hhmm)}"
    if trigger.startswith("daily@"):
        return f"Every day at {_clock(trigger[6:])}"
    if trigger.startswith("event:"):
        e = trigger[6:]
        return {"supply_low": f"Whenever a{'n' if labels.get('supply', 'supply')[0].lower() in 'aeiou' else ''} "
                              f"{labels.get('supply', 'supply').lower()} runs low",
                "job_created": f"Whenever a new {labels.get('job', 'order').lower()} comes in",
                "bill_added": "Whenever a new bill is added"}.get(e, f"When {e} happens")
    return "Only when you press Run now"


def describe_condition(c: dict, units: dict, labels: dict | None = None) -> str:
    labels = labels or {}
    kind = c["type"]
    if kind == "supply_below":
        unit = units.get(c["supply"], "")
        return f"{c['supply']} is below {c['qty']:g}{' ' + unit if unit and unit != 'each' else ''}"
    if kind == "any_supply_low":
        return f"any {labels.get('supply', 'supply').lower()} is running low"
    if kind == "open_jobs_above":
        return f"more than {c['count']} {labels.get('jobs', 'orders').lower()} are open"
    if kind == "bills_due_within":
        return f"a bill is due within {c['days']} days"
    if kind == "sales_today_below":
        return f"today's sales are under ${c['amount']:,.2f}"
    return kind


def describe_action(a: dict, labels: dict | None = None) -> str:
    if a["type"] == "draft_reorder":
        what = ", ".join(a.get("supplies", [])) or "everything that's low"
        who = f" from {a['supplier']}" if a.get("supplier") else ""
        if a.get("supplier") and not a.get("supplies"):
            what = "everything low"
        return f"Draft a reorder of {what}{who} (waits for your OK)"
    if a["type"] == "create_task":
        return f"Add a to-do: “{a['title']}”"
    if a["type"] == "pay_bills_due":
        return f"Ask you to approve paying bills due within {a['days']} days"
    return a["type"]


def describe(business_id: int, rule: Rule) -> dict:
    cat = _catalog(business_id)
    return {
        "when": describe_trigger(rule.trigger, cat["labels"]),
        "if": [describe_condition(c, cat["supplies"], cat["labels"]) for c in rule.conditions],
        "then": describe_action(rule.action, cat["labels"]),
    }


# --- storage -------------------------------------------------------------------------

def save(business_id: int, text: str, rule: Rule) -> int:
    with db.session() as s:
        a = db.Automation(business_id=business_id, description=text.strip(), trigger=rule.trigger,
                          conditions={"all": rule.conditions}, action=rule.action, enabled=True)
        s.add(a)
        s.flush()
        aid = a.id
    events.emit("automation_saved", business_id=business_id, automation_id=aid, trigger=rule.trigger)
    return aid


def list_all(business_id: int) -> list[db.Automation]:
    with db.session() as s:
        return list(s.scalars(select(db.Automation).where(db.Automation.business_id == business_id)
                              .order_by(db.Automation.id.desc())))


def rule_of(a: db.Automation) -> Rule:
    return Rule(a.trigger, list((a.conditions or {}).get("all", [])), dict(a.action or {}))


def _own(s, business_id: int, automation_id: int) -> db.Automation | None:
    a = s.get(db.Automation, automation_id)
    return a if a is not None and a.business_id == business_id else None


def set_enabled(business_id: int, automation_id: int, enabled: bool) -> None:
    with db.session() as s:
        if a := _own(s, business_id, automation_id):
            a.enabled = enabled


def delete(business_id: int, automation_id: int) -> None:
    with db.session() as s:
        if a := _own(s, business_id, automation_id):
            s.delete(a)


# --- running -------------------------------------------------------------------------

def check(business_id: int, c: dict, now: datetime | None = None) -> tuple[bool, str]:
    """Evaluate one condition against live data. Returns (true?, what we found)."""
    now = now or datetime.now()
    with db.session() as s:
        kind = c["type"]
        if kind == "supply_below":
            sup = s.scalar(select(db.Supply).where((db.Supply.business_id == business_id)
                                                   & (db.Supply.name == c["supply"])))
            if sup is None:
                return False, f"{c['supply']} no longer exists"
            return sup.qty_on_hand < c["qty"], f"{sup.name}: {sup.qty_on_hand:g} {sup.unit} on hand"
        if kind == "any_supply_low":
            low = s.scalars(select(db.Supply.name).where((db.Supply.business_id == business_id)
                                                         & (db.Supply.qty_on_hand <= db.Supply.reorder_point))).all()
            return bool(low), f"Low: {', '.join(low)}" if low else "Nothing is low"
        if kind == "open_jobs_above":
            n = s.scalar(select(func.count()).select_from(db.Job).where(
                (db.Job.business_id == business_id) & db.Job.status.in_(["new", "in_progress"])))
            return n > c["count"], f"{n} open"
        if kind == "bills_due_within":
            due = s.scalars(select(db.Money).where(
                (db.Money.business_id == business_id) & (db.Money.direction == "out")
                & (db.Money.status == "unpaid") & (db.Money.due_date <= now.date() + timedelta(days=c["days"])))).all()
            return bool(due), (f"{len(due)} bill(s) due: " + ", ".join(m.vendor for m in due)) if due else "None due"
        if kind == "sales_today_below":
            total = s.scalar(
                select(func.coalesce(func.sum(db.JobItem.qty * db.Offering.price), 0))
                .join(db.Job, db.JobItem.job_id == db.Job.id).join(db.Offering, db.JobItem.offering_id == db.Offering.id)
                .where((db.Job.business_id == business_id) & (db.Job.status != "cancelled")
                       & (db.Job.created_at >= datetime.combine(now.date(), time.min))))
            return float(total) < c["amount"], f"Sales today: ${float(total):,.2f}"
    return False, f"Unknown check {kind}"


def _do(business_id: int, action: dict) -> str:
    kind = action["type"]
    if kind == "draft_reorder":
        cat = _catalog(business_id)
        data = {"business_id": business_id}
        if action.get("supplies"):
            with db.session() as s:
                data["supply_ids"] = list(s.scalars(select(db.Supply.id).where(
                    (db.Supply.business_id == business_id) & db.Supply.name.in_(action["supplies"]))))
        elif action.get("supplier"):
            data["supplier_id"] = cat["suppliers"][action["supplier"]][0]
        results = events.emit("reorder_requested", **data)
        made = [x for r in results if isinstance(r, list) for x in r]
        if not results:
            return "No module is set up to handle reorders."
        return f"Drafted {len(made)} reorder(s) into your approvals inbox." if made else "Nothing needed reordering."
    if kind == "create_task":
        with db.session() as s:
            s.add(db.Task(business_id=business_id, title=action["title"], due_date=date.today(),
                          status="open", kind="general"))
        return f"Added to-do: {action['title']}"
    if kind == "pay_bills_due":
        results = events.emit("pay_bills_requested", business_id=business_id, days=action["days"])
        made = [x for r in results if isinstance(r, list) for x in r]
        return f"Sent {len(made)} payment request(s) to your approvals inbox." if made else "No bills to pay."
    return f"Unknown action {kind}"


def run(business_id: int, automation_id: int, now: datetime | None = None, reason: str = "manual") -> RunResult:
    """Check the conditions against live data; if they all pass, do the action."""
    now = now or datetime.now()
    with db.session() as s:
        a = s.get(db.Automation, automation_id)
        if a is None or a.business_id != business_id:
            raise AutomationError(f"No automation #{automation_id}")
        rule = rule_of(a)
    checks = [check(business_id, c, now) for c in rule.conditions]
    met = all(ok for ok, _ in checks)
    did = _do(business_id, rule.action) if met else "Conditions not met, so nothing was done."
    events.emit("automation_ran", business_id=business_id, automation_id=automation_id, reason=reason,
                met=met, did=did, checks=[t for _, t in checks], at=now.isoformat(timespec="seconds"))
    return RunResult(met, checks, did)


def last_runs(business_id: int, limit: int = 20) -> list[dict]:
    with db.session() as s:
        rows = s.execute(select(db.EventLog.payload, db.EventLog.created_at).where(
            (db.EventLog.business_id == business_id) & (db.EventLog.event_type == "automation_ran"))
            .order_by(db.EventLog.id.desc()).limit(limit)).all()
    return [{**p, "ran_at": p.get("at"), "at": at} for p, at in rows]


def _last_run_at(business_id: int, automation_id: int) -> datetime | None:
    for r in last_runs(business_id, 200):
        if r.get("automation_id") == automation_id and r.get("reason") == "schedule":
            return datetime.fromisoformat(r["ran_at"]) if r.get("ran_at") else r["at"]
    return None


def due_now(trigger: str, now: datetime, last_run: datetime | None) -> bool:
    """Has a scheduled time passed (today) since the last scheduled run?"""
    if trigger.startswith("weekly:"):
        days, hhmm = trigger[7:].split("@")
        if DAYS[now.weekday()] not in days.split(","):
            return False
    elif trigger.startswith("daily@"):
        hhmm = trigger[6:]
    else:
        return False
    slot = datetime.combine(now.date(), datetime.strptime(hhmm, "%H:%M").time())
    return now >= slot and (last_run is None or last_run < slot)


def run_due(business_id: int, now: datetime | None = None) -> list[RunResult]:
    """Run every enabled scheduled automation whose time has come (called on each clock tick)."""
    now = now or datetime.now()
    out = []
    for a in list_all(business_id):
        if a.enabled and due_now(a.trigger, now, _last_run_at(business_id, a.id)):
            out.append(run(business_id, a.id, now, reason="schedule"))
    return out


def run_for_event(business_id: int, event: str) -> list[RunResult]:
    return [run(business_id, a.id, reason=f"event:{event}") for a in list_all(business_id)
            if a.enabled and a.trigger == f"event:{event}"]
