"""AI Control Center: one assistant on the dashboard that can read every module and act.

    from src.core import control
    reply = control.run(business_id, "what's low? draft the reorders", history, auto_apply=False)
    reply.text            # the answer
    reply.tool_calls      # every lookup and action, with inputs and results
    reply.screen          # what the dashboard should do next: open a page, set a filter,
                          # highlight new approval cards

Guardrails (enforced here, not just asked of the AI):
- business_id comes from the session and is hidden from the AI (agent._bind), so it can't
  reach another business. Approval ids it sends are checked against this business too.
- Nothing is spent directly. Module tools only create approval requests.
- The AI can approve or reject a request only when the owner turned Auto-apply on, and only
  if it costs nothing or no more than the business's auto-approve limit. Everything else waits.
- At most MAX_TURNS AI steps per message, and MAX_MESSAGES_PER_HOUR messages per business.
"""

from __future__ import annotations

import json
import time
from collections import defaultdict, deque
from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Callable

from sqlalchemy import func, select

from src.core import agent, approvals, db, registry
from src.core.agent import ToolCall
from src.core.llm import LLMError, ask

MAX_TURNS = 8
MAX_MESSAGES_PER_HOUR = 40
CORE_PAGES = {"home": "The command center (this dashboard)", "ask": "The full-page chat"}

_recent: dict[int, deque] = defaultdict(deque)


@dataclass
class Screen:
    """What the dashboard should do after the reply (read by app.py on the next rerun)."""
    page: str | None = None
    filter: str | None = None
    new_approvals: list[int] = field(default_factory=list)
    applied: list[int] = field(default_factory=list)
    rejected: list[int] = field(default_factory=list)


@dataclass
class ControlReply:
    text: str
    tool_calls: list[ToolCall] = field(default_factory=list)
    screen: Screen = field(default_factory=Screen)


def pages(business_id: int) -> dict[str, str]:
    """Pages the AI may open: the core ones plus one per enabled module."""
    out = dict(CORE_PAGES)
    for m in registry.load(business_id):
        out[m["name"]] = registry.label(m, None)
    return out


def snapshot(business_id: int) -> dict:
    """The dashboard numbers, with plain queries (no module imports)."""
    today = date.today()
    with db.session() as s:
        open_jobs = s.scalar(select(func.count()).select_from(db.Job).where(
            (db.Job.business_id == business_id) & db.Job.status.in_(["new", "in_progress"])))
        low = s.scalars(select(db.Supply.name).where(
            (db.Supply.business_id == business_id) & (db.Supply.qty_on_hand <= db.Supply.reorder_point))).all()
        bills = s.execute(select(db.Money.vendor, db.Money.amount, db.Money.due_date).where(
            (db.Money.business_id == business_id) & (db.Money.direction == "out")
            & (db.Money.status == "unpaid") & (db.Money.due_date <= today + timedelta(days=7)))).all()
    pending = approvals.list_approvals(business_id)
    return {
        "open_jobs": open_jobs,
        "low_supplies": list(low),
        "bills_due_7_days": [{"vendor": v, "amount": a, "due": str(d)} for v, a, d in bills],
        "pending_approvals": len(pending),
        "pending_total": round(sum(float((a.payload or {}).get("amount") or 0) for a in pending), 2),
    }


def core_tools(business_id: int, screen: Screen, auto_apply: bool) -> list[Callable]:
    """Dashboard-level tools: the approvals inbox, the snapshot and page navigation."""

    def get_dashboard_snapshot() -> str:
        """The dashboard at a glance: open jobs, low supplies, bills due in 7 days and how many
        requests wait for approval."""
        return json.dumps(snapshot(business_id), default=str)

    def list_pending_approvals() -> str:
        """Every request waiting in the owner's approvals inbox, newest first, with its id,
        module, summary and amount."""
        rows = approvals.list_approvals(business_id)
        return json.dumps({"auto_apply": auto_apply, "pending": [
            {"id": a.id, "module": a.module, "action": a.action_type, "summary": a.summary,
             "amount": (a.payload or {}).get("amount")} for a in rows]})

    def approve_request(approval_id: int) -> str:
        """Approve one pending request from the approvals inbox. This only works when the owner
        has turned on Auto-apply, and only for requests that cost nothing or stay within the
        auto-approve limit. Otherwise the request keeps waiting for the owner.

        Args:
            approval_id: The id from list_pending_approvals.
        """
        if not auto_apply:
            return json.dumps({"status": "waiting", "why": "Auto-apply is off. The owner approves it."})
        if not approvals.within_limit(business_id, approval_id):
            return json.dumps({"status": "waiting", "why": "Above the auto-approve limit. The owner approves it."})
        approvals.approve(approval_id, business_id)
        screen.applied.append(approval_id)
        return json.dumps({"status": "approved", "id": approval_id})

    def reject_request(approval_id: int) -> str:
        """Reject one pending request from the approvals inbox. Only works when the owner has
        turned on Auto-apply.

        Args:
            approval_id: The id from list_pending_approvals.
        """
        if not auto_apply:
            return json.dumps({"status": "waiting", "why": "Auto-apply is off. The owner decides."})
        approvals.reject(approval_id, business_id)
        screen.rejected.append(approval_id)
        return json.dumps({"status": "rejected", "id": approval_id})

    def open_page(page: str, filter: str = "") -> str:
        """Open a page of the app for the owner, optionally with a search filter on it.

        Args:
            page: One of the page names from the system prompt (e.g. "inventory", "bills", "home").
            filter: Optional words to filter that page by, e.g. a supplier or item name.
        """
        allowed = pages(business_id)
        if page not in allowed:
            return json.dumps({"error": f"Unknown page '{page}'. Pages: {', '.join(allowed)}"})
        screen.page, screen.filter = page, (filter or "").strip() or None
        return json.dumps({"status": "opening", "page": page, "filter": screen.filter})

    return [get_dashboard_snapshot, list_pending_approvals, approve_request, reject_request, open_page]


def tools(business_id: int, screen: Screen, auto_apply: bool, log: list[ToolCall]) -> list[Callable]:
    """Every module tool plus the core ones, all bound to this business and logged."""
    every = registry.tools_for(business_id) + core_tools(business_id, screen, auto_apply)
    return [agent._bind(t, business_id, log) for t in every]


def _rules(business_id: int, auto_apply: bool) -> str:
    names = ", ".join(f"{k} ({v})" for k, v in pages(business_id).items())
    return (
        "\n\nYou are the control center on the owner's dashboard. You can look at every part of "
        "the business and act through tools. Use several tools in one go when a question needs it.\n"
        f"- Pages you can open with open_page: {names}. Open one when the owner asks to see something.\n"
        "- Money actions only create requests in the approvals inbox. "
        + ("Auto-apply is ON: you may approve or reject requests, but anything above the auto-approve "
           "limit still waits for the owner." if auto_apply else
           "Auto-apply is OFF: never claim you approved anything; the owner decides.")
        + "\n- Say plainly what you did and what is waiting."
    )


def _allow(business_id: int, now: float | None = None) -> bool:
    """Per-business message budget: at most MAX_MESSAGES_PER_HOUR in a rolling hour."""
    now = time.monotonic() if now is None else now
    q = _recent[business_id]
    while q and now - q[0] > 3600:
        q.popleft()
    if len(q) >= MAX_MESSAGES_PER_HOUR:
        return False
    q.append(now)
    return True


def reset_budget() -> None:
    """Forget the message budget (tests)."""
    _recent.clear()


def run(business_id: int, message: str, history: list[dict[str, str]] | None = None,
        auto_apply: bool = False) -> ControlReply:
    """Answer one owner message from the dashboard, with every tool available."""
    with db.session() as s:
        business = s.get(db.Business, business_id)
        if business is None:
            raise ValueError(f"No business {business_id}")
        system = agent._system(business)
    if not _allow(business_id):
        raise LLMError("That's a lot of questions this hour. Give it a few minutes.")

    screen, log = Screen(), []
    before = {a.id for a in approvals.list_approvals(business_id)}
    prompt = message
    if history:
        prompt = (f"Conversation so far:\n{agent._transcript(history)}\n\n"
                  f"Owner's new message: {message}\n\n"
                  "Answer the new message. Re-check numbers with tools; earlier answers may be out of date.")
    text = ask(prompt, tools=tools(business_id, screen, auto_apply, log), model=agent.AGENT_MODEL,
               system=system + _rules(business_id, auto_apply), max_turns=MAX_TURNS)
    screen.new_approvals = [a.id for a in approvals.list_approvals(business_id) if a.id not in before]
    return ControlReply(text=text, tool_calls=log, screen=screen)
