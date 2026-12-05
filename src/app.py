"""Streamlit entry point: sidebar, navigation and the command center (home page).

Run:  uv run streamlit run src/app.py
Look and feel: .streamlit/config.toml (theme) + src/assets/style.css + src/ui.py (shared pieces).
"""

from __future__ import annotations

import json
import os
from datetime import date, datetime, time, timedelta
from html import escape
from pathlib import Path

import streamlit as st
from sqlalchemy import func, select

from src import ui
from src.core import approvals, control, db, events, registry  # importable because `uv sync` installs this repo
from src.core.llm import LLMError, ask

ASSETS = Path(__file__).parent / "assets"
DEV_MODULES: set[str] = set()   # modules shown under "Developer" in the menu

st.set_page_config(page_title="BizAgent", page_icon=str(ASSETS / "icon.svg"), layout="wide")
ui.css()
db.init_db()

money, plural, when, ago = ui.money, ui.plural, ui.relative_day, ui.ago


# --- data (plain queries, no LLM) ----------------------------------------------------

def list_businesses() -> list[db.Business]:
    with db.session() as s:
        return list(s.scalars(select(db.Business).order_by(db.Business.name)))


def _sales_on(s, business_id: int, day: date) -> tuple[float, int]:
    window = (db.Job.business_id == business_id) & (db.Job.status != "cancelled") \
        & db.Job.created_at.between(datetime.combine(day, time.min), datetime.combine(day, time.max))
    total = s.scalar(
        select(func.coalesce(func.sum(db.JobItem.qty * db.Offering.price), 0))
        .join(db.Job, db.JobItem.job_id == db.Job.id)
        .join(db.Offering, db.JobItem.offering_id == db.Offering.id)
        .where(window))
    count = s.scalar(select(func.count()).select_from(db.Job).where(window))
    return float(total), count


def snapshot(business_id: int) -> dict:
    """Everything the command center shows, computed with regular code."""
    today = date.today()
    with db.session() as s:
        sales, jobs = _sales_on(s, business_id, today)
        last_week_sales, _ = _sales_on(s, business_id, today - timedelta(days=7))
        open_jobs = s.scalars(select(db.Job).where(
            (db.Job.business_id == business_id) & db.Job.status.in_(["new", "in_progress"]))).all()
        low = s.scalars(select(db.Supply).where(
            (db.Supply.business_id == business_id) & (db.Supply.qty_on_hand <= db.Supply.reorder_point))
            .order_by((db.Supply.qty_on_hand / func.nullif(db.Supply.reorder_point, 0)))).all()
        bills = s.scalars(select(db.Money).where(
            (db.Money.business_id == business_id) & (db.Money.direction == "out")
            & (db.Money.status == "unpaid") & (db.Money.due_date <= today + timedelta(days=30)))
            .order_by(db.Money.due_date)).all()
        tasks = s.scalars(select(db.Task).where(
            (db.Task.business_id == business_id) & (db.Task.status == "open")
            & (db.Task.due_date <= today + timedelta(days=30))).order_by(db.Task.due_date)).all()
    bills_week = [b for b in bills if b.due_date <= today + timedelta(days=7)]
    return {
        "sales": sales, "jobs": jobs, "last_week_sales": last_week_sales,
        "open_jobs": len(open_jobs),
        "cooking": sum(j.status == "in_progress" for j in open_jobs),
        "oldest_open": min((j.created_at for j in open_jobs), default=None),
        "low": [x.name for x in low],
        "bills_week": bills_week, "bills_week_total": sum(b.amount for b in bills_week),
        "bills": bills, "tasks": tasks,
    }


def briefing(n: dict, labels: dict) -> str:
    """The day in two or three short sentences, the way a manager would say it."""
    job, jobs = labels.get("job", "job").lower(), labels.get("jobs", "jobs").lower()
    lines = []
    if n["open_jobs"]:
        lines.append(f"{plural(n['open_jobs'], job, jobs)} {'is' if n['open_jobs'] == 1 else 'are'} open"
                     + (f", {n['cooking']} being made now." if n["cooking"] else "."))
    if n["low"]:
        lines.append(f"{ui.sentence(plural(len(n['low']), 'thing'))} "
                     f"{'is' if len(n['low']) == 1 else 'are'} running low: {ui.join_names(n['low'])}.")
    if n["bills_week"]:
        b = n["bills_week"][0]
        lines.append(f"{money(b.amount)} to {b.vendor} is due {when(b.due_date)}.")
    if not lines:
        return "A quiet one. Nothing open, nothing running low and no bills due this week."
    return ui.sentence(" ".join(lines))


def top_items(business_id: int, start: datetime, end: datetime, limit: int = 3) -> list[dict]:
    with db.session() as s:
        rows = s.execute(
            select(db.Offering.name, func.sum(db.JobItem.qty).label("qty"))
            .join(db.JobItem, db.JobItem.offering_id == db.Offering.id)
            .join(db.Job, db.JobItem.job_id == db.Job.id)
            .where((db.Job.business_id == business_id) & (db.Job.status != "cancelled")
                   & db.Job.created_at.between(start, end))
            .group_by(db.Offering.name).order_by(func.sum(db.JobItem.qty).desc()).limit(limit)).all()
    return [{"name": n, "qty": int(q)} for n, q in rows]


def briefing_facts(business: db.Business, n: dict, pending: list[db.Approval]) -> dict:
    """The only numbers the AI briefing may use. All computed here with regular code."""
    today = date.today()
    week_start = datetime.combine(today - timedelta(days=6), time.min)
    with db.session() as s:
        week_sales = [_sales_on(s, business.id, today - timedelta(days=i)) for i in range(7)]
    labels = (business.config or {}).get("labels", {})
    return {
        "business": business.name, "today": f"{today:%A %B} {today.day}", "now": datetime.now().strftime("%H:%M"),
        "words": {"job": labels.get("job", "job"), "supplies": labels.get("supplies", "supplies")},
        "sales_today": round(n["sales"], 2), "jobs_today": n["jobs"],
        "sales_same_day_last_week": round(n["last_week_sales"], 2),
        "sales_last_7_days": round(sum(x for x, _ in week_sales), 2),
        "jobs_last_7_days": sum(c for _, c in week_sales),
        "top_items_today": top_items(business.id, datetime.combine(today, time.min), datetime.now()),
        "top_items_last_7_days": top_items(business.id, week_start, datetime.now()),
        "open_jobs": n["open_jobs"], "in_progress": n["cooking"],
        "oldest_open_minutes": int((datetime.now() - n["oldest_open"]).total_seconds() // 60) if n["oldest_open"] else 0,
        "low_supplies": n["low"],
        "bills_due_7_days": [{"vendor": b.vendor, "amount": b.amount, "due": when(b.due_date)} for b in n["bills_week"]],
        "deadlines_30_days": [{"task": x.title, "due": when(x.due_date)} for x in n["tasks"]],
        "waiting_for_approval": [{"what": a.summary, "amount": (a.payload or {}).get("amount")} for a in pending],
    }


def ai_briefing(facts: dict) -> str:
    return ask(
        "Write the owner's morning briefing as exactly 5 short bullet points (start each with '- '). "
        "Use ONLY the facts in this JSON; do not invent or estimate any number, name or date. "
        "Lead with what needs action today (approvals, low supplies, bills, late work), then how sales are doing. "
        "Plain friendly English, no headings, no intro line, each bullet under 25 words.\n\n"
        f"FACTS:\n{json.dumps(facts, indent=1, default=str)}")


# --- which business ------------------------------------------------------------------

businesses = list_businesses()
if not businesses:
    ui.page_header("Welcome to BizAgent", "There’s no business set up yet. Load the demo restaurant, "
                   "then refresh this page.")
    st.code("uv run python -m src.seed.pizza_shop")
    st.stop()

by_id = {b.id: b for b in businesses}
if st.session_state.get("business_id") not in by_id:
    st.session_state["business_id"] = businesses[0].id

business = by_id[st.session_state["business_id"]]
config = business.config or {}
labels = config.get("labels", {})
modules = registry.load(business.id)

# About once a minute, let modules do time-based work (e.g. scheduled automations).
_tick_key = f"last_tick_{business.id}"
if (datetime.now() - st.session_state.get(_tick_key, datetime.min)).total_seconds() >= 60:
    st.session_state[_tick_key] = datetime.now()
    events.emit("clock_tick", business_id=business.id)


# --- command center page -------------------------------------------------------------

def command_center() -> None:
    ui.flash("flash")
    n = snapshot(business.id)
    pending = approvals.list_approvals(business.id)
    d = date.today()
    st.markdown(
        '<div class="ba-hero"><div class="ba-hero-grid"></div><div class="ba-hero-beam"></div>'
        f'<div class="ba-live"><i></i>Live · {escape(business.name)} · {escape(ui.day(d))}</div>'
        f'<div class="ba-title">{escape(ui.greeting())}</div></div>', unsafe_allow_html=True)

    # The day in words: plain sentences, or the AI briefing once it has been written.
    brief_key = f"ai_brief_{business.id}_{d.isoformat()}"
    ai_text = st.session_state.get(brief_key)
    if ai_text:
        bullets = [b.lstrip("-•* ").strip() for b in ai_text.splitlines() if b.strip().startswith(("-", "•", "*"))]
        body = ('<ul class="ba-summary-list">' + "".join(f"<li>{escape(b)}</li>" for b in bullets[:5]) + "</ul>"
                if bullets else f'<p class="ba-summary">{escape(ai_text)}</p>')
        st.markdown(body + '<div class="ba-foot">Written by the assistant from today’s numbers only.</div>',
                    unsafe_allow_html=True)
    else:
        st.markdown(f'<p class="ba-summary">{escape(briefing(n, labels))}</p>', unsafe_allow_html=True)
    with st.container(key="brief_actions"):
        if st.button("Write a fuller briefing" if not ai_text else "Write it again", type="tertiary",
                     key="ai_brief_btn"):
            with st.spinner("Reading today’s numbers…"):
                try:
                    st.session_state[brief_key] = ai_briefing(briefing_facts(business, n, pending))
                except LLMError as e:
                    st.session_state["flash_error"] = str(e)
            st.rerun()
    if err := st.session_state.pop("flash_error", None):
        st.warning(err)
    ui.gap(16)

    job, jobs = labels.get("job", "job").lower(), labels.get("jobs", "jobs").lower()
    supplies = labels.get("supplies", "supplies").lower()
    if n["last_week_sales"]:
        change = (n["sales"] - n["last_week_sales"]) / n["last_week_sales"] * 100
        sales_note = f"{'+' if change >= 0 else '−'}{abs(change):.0f}% vs last {d:%A}"
    else:
        sales_note = f"{plural(n['jobs'], job, jobs)} so far" if n["jobs"] else f"No {jobs} yet today"
    if n["oldest_open"]:
        open_note = (f"{n['cooking']} being made · " if n["cooking"] else "") + f"oldest {ago(n['oldest_open'])}"
    else:
        open_note = "Nothing waiting"
    next_bill = n["bills_week"][0] if n["bills_week"] else None
    ui.metrics([
        ui.Metric("Sales today", money(n["sales"]), sales_note),
        ui.Metric(f"Open {jobs}", str(n["open_jobs"]), open_note),
        ui.Metric(f"Low {supplies}", str(len(n["low"])),
                  ui.sentence(ui.join_names(n["low"], limit=2)) if n["low"] else "Everything is stocked",
                  urgent=bool(n["low"])),
        ui.Metric("Bills this week", money(n["bills_week_total"]),
                  f"{next_bill.vendor}, {when(next_bill.due_date)}" if next_bill else "Nothing due",
                  urgent=bool(next_bill and (next_bill.due_date - d).days <= 1)),
    ])

    control_center(pending)
    ui.gap(40)

    left, right = st.columns([3, 2], gap="large")
    with left:
        approvals_section(pending)
    with right:
        upcoming_section(n)


CC_EXAMPLES = ["What needs me today?", "Are we low on anything?", "Draft reorders for what's low",
               "Show me the bills"]


def control_center(pending: list[db.Approval]) -> None:
    """The AI control center: one chat that can read every module, open pages and draft actions."""
    bid = business.id
    hist_key, auto_key = f"cc_history_{bid}", f"cc_auto_{bid}"
    history: list[dict] = st.session_state.setdefault(hist_key, [])
    with st.container(key="cc_panel"):
        top, toggle = st.columns([3, 1], vertical_alignment="center")
        top.markdown(
            '<div class="ba-cc-head"><span class="ba-cc-orb"></span><b>Control center</b>'
            f'<span class="ba-chip">{escape(business.name)}</span>'
            f'<span class="ba-chip{" hot" if pending else ""}">{plural(len(pending), "waiting", "waiting")}</span>'
            '</div><div class="ba-cc-sub">Ask about anything, or tell it what to do. '
            'Money stuff always lands in your approvals.</div>', unsafe_allow_html=True)
        auto = toggle.toggle("Auto-apply AI actions", key=auto_key,
                             help="The assistant may approve requests that cost nothing or stay under your "
                                  "auto-approve limit. Bigger ones still wait for you.")
        if history:
            with st.container(height=320, key="cc_log"):
                for m in history:
                    with st.chat_message(m["role"]):
                        st.markdown(m["content"])
                        if m.get("tools"):
                            st.markdown('<div class="ba-used">used: ' + escape(", ".join(dict.fromkeys(m["tools"])))
                                        + "</div>", unsafe_allow_html=True)
            picked = None
        else:
            picked = st.pills("Try", CC_EXAMPLES, key=f"cc_pick_{bid}_{len(history)}", label_visibility="collapsed")
        question = st.chat_input("Ask or tell the assistant…", key=f"cc_input_{bid}") or picked
        if history and st.button("Clear chat", type="tertiary", key="cc_clear"):
            st.session_state[hist_key] = []
            st.rerun()
    if not question:
        return
    with st.spinner("Working across your business…"):
        try:
            reply = control.run(bid, question, history=[{"role": m["role"], "content": m["content"]}
                                                        for m in history], auto_apply=auto)
        except LLMError as e:
            st.session_state["flash_error"] = str(e)
            st.rerun()
    history += [{"role": "user", "content": question},
                {"role": "assistant", "content": reply.text, "tools": [c.name for c in reply.tool_calls]}]
    sc = reply.screen
    st.session_state[f"cc_new_{bid}"] = sc.new_approvals
    notes = []
    if sc.new_approvals:
        notes.append(f"{plural(len(sc.new_approvals), 'new request')} in your approvals")
    if sc.applied:
        notes.append(f"{plural(len(sc.applied), 'request')} auto-applied")
    if sc.rejected:
        notes.append(f"{len(sc.rejected)} rejected")
    if notes:
        st.session_state["flash"] = ui.sentence(", ".join(notes)) + "."
    if sc.page and sc.page != "home" and sc.page in PAGE_BY_NAME:
        if sc.filter:
            st.session_state[f"filter_{sc.page}"] = sc.filter
        st.session_state["page_flash"] = "Opened by the assistant" + (f" · filter: {sc.filter}" if sc.filter else "")
        st.switch_page(PAGE_BY_NAME[sc.page])
    st.rerun()


@st.dialog("Edit before you decide", width="large")
def edit_dialog(approval_id: int) -> None:
    a = approvals.get(approval_id)
    p = dict(a.payload or {})
    summary = st.text_input("What it does", a.summary)
    amount, changes = p.get("amount"), {}
    if p.get("lines"):
        st.caption("Change a quantity and the total updates.")
        rows = st.data_editor(
            [{"Item": x.get("name", ""), "Qty": float(x["qty"]), "Unit": x.get("unit", ""),
              "Unit cost": float(x.get("unit_cost", 0))} for x in p["lines"]],
            hide_index=True, width="stretch", disabled=["Item", "Unit", "Unit cost"],
            column_config={"Qty": st.column_config.NumberColumn(min_value=0, format="%g"),
                           "Unit cost": st.column_config.NumberColumn(format="$%.2f")})
        lines = [{**x, "qty": r["Qty"], "cost": round(r["Qty"] * r["Unit cost"], 2)} for x, r in zip(p["lines"], rows)]
        changes["lines"] = [x for x in lines if x["qty"] > 0]
        amount = round(sum(x["cost"] for x in changes["lines"]), 2)
        st.markdown(f"**New total: {money(amount)}**")
    elif amount is not None:
        amount = st.number_input("Amount ($)", min_value=0.0, value=float(amount), step=1.0)
    if "message" in p:
        changes["message"] = st.text_area("Email", p["message"], height=220)
    if st.button("Save changes", type="primary"):
        approvals.update(approval_id, summary=summary, payload=changes, amount=amount, business_id=business.id)
        st.session_state["flash"] = "Saved. It’s still waiting for your OK."
        st.rerun()


def approvals_section(pending: list[db.Approval]) -> None:
    module_labels = {m["name"]: registry.label(m, business.type) for m in modules}
    limit = config.get("rules", {}).get("auto_approve_limit")
    ui.section("Needs your approval",
               "Nothing that costs money happens until you say so."
               + (f" Anything under {ui.money_round(limit)} goes through on its own." if limit else ""))
    if not pending:
        ui.empty_state("Nothing needs your approval.",
                       "When a reorder or a bill payment is drafted, it will wait here for you.")
        return
    if len(pending) > 1:
        total = sum(float((a.payload or {}).get("amount") or 0) for a in pending)
        if st.button(f"Approve all {len(pending)}" + (f" · {money(total)}" if total else ""), key="approve_all"):
            done = approvals.approve_all(business.id, [a.id for a in pending])
            st.session_state["flash"] = f"Approved {plural(len(done), 'request')}. They’re on their way."
            st.rerun()
    fresh = set(st.session_state.pop(f"cc_new_{business.id}", []))
    for a in pending:
        p = a.payload or {}
        amount = p.get("amount")
        with st.container(key=f"box_approval_{'new_' if a.id in fresh else ''}{a.id}"):
            source = module_labels.get(a.module, a.module.title())
            ui.item(a.summary, escape(f"{source} · {ago(a.created_at)}")
                    + (f" · <b>{money(amount)}</b>" if amount is not None else ""))
            if p.get("message"):
                with st.expander(f"Read the email{' to ' + p['email_to'] if p.get('email_to') else ''}"):
                    if p.get("subject"):
                        st.markdown(f"**Subject:** {p['subject']}")
                    st.text(p["message"])
            buttons = st.container(horizontal=True, gap="small")
            if buttons.button("Approve", key=f"approve_{a.id}", type="primary"):
                approvals.approve(a.id, business.id)
                st.session_state["flash"] = "Approved. It’s on its way."
                st.rerun()
            if buttons.button("Edit", key=f"edit_{a.id}"):
                edit_dialog(a.id)
            if buttons.button("Reject", key=f"reject_{a.id}", type="tertiary"):
                approvals.reject(a.id, business.id)
                st.session_state["flash"] = "Rejected. Nothing was sent."
                st.rerun()


def upcoming_section(n: dict) -> None:
    ui.section("Coming up", "Bills and deadlines in the next 30 days.")
    items = [(b.due_date, "Bill", b.vendor, money(b.amount)) for b in n["bills"]]
    items += [(t.due_date, ui.sentence(t.kind) if t.kind != "general" else "Task", t.title, "") for t in n["tasks"]]
    if not items:
        ui.empty_state("Nothing due this month.", "New bills and deadlines will show up here as they come in.")
        return
    ui.rows([
        ui.row(text, ui.pill(kind) + (f"<span>{escape(detail)}</span>" if detail else ""),
               ui.urgent(when(due)) if (due - date.today()).days <= 2 else escape(when(due)))
        for due, kind, text, detail in sorted(items, key=lambda i: i[0])])


# --- navigation: our own sidebar (plain text, current page in bold) ---------------------

# Modules whose menu name comes from the business's own words (Business.config labels).
NAV_LABEL = {"orders": "jobs", "inventory": "supplies", "staff": "staff", "customers": "customers"}


def module_page(m: dict) -> st.Page:
    title = labels.get(NAV_LABEL.get(m["name"], ""), "") or registry.label(m, business.type)
    return st.Page(m["page"], title=title, url_path=m["name"])


home = st.Page(command_center, title="Command center", default=True)
chat = st.Page("pages/agent.py", title="Ask BizAgent", url_path="ask")
sections = {"": [home, chat]}
if business_pages := [module_page(m) for m in modules if m["name"] not in DEV_MODULES]:
    sections["Run the business"] = business_pages
if dev_pages := [module_page(m) for m in modules if m["name"] in DEV_MODULES]:
    sections["Developer"] = dev_pages
PAGE_BY_NAME = {"home": home, "ask": chat, **{pg.url_path: pg for pg in business_pages + dev_pages}}
current = st.navigation(sections, position="hidden")
if current.url_path and (note := st.session_state.pop("page_flash", None)):
    st.toast(note)

with st.sidebar:
    st.markdown(f'<div class="ba-biz" title="{escape(business.name)}">{escape(business.name)}</div>'
                f'<div class="ba-biz-sub">{escape(config.get("town") or business.type.replace("_", " ").title())}</div>',
                unsafe_allow_html=True)
    with st.container(key="sidenav"):
        for group, pages in sections.items():
            if group:
                st.markdown(f'<div class="ba-nav-group">{escape(group)}</div>', unsafe_allow_html=True)
            for pg in pages:
                on = pg.url_path == current.url_path
                with st.container(key=f"nav_{'on_' if on else ''}{pg.url_path or 'home'}"):
                    st.page_link(pg, label=pg.title)
    ui.gap(24)
    if len(by_id) > 1:
        st.selectbox("Business", options=list(by_id), format_func=lambda i: by_id[i].name, key="business_id")
    st.markdown('<div class="ba-side-foot">' + ("Assistant is on" if os.getenv("ANTHROPIC_API_KEY")
                else "Assistant is off. Add your key to .env to turn it on.") + "</div>", unsafe_allow_html=True)

current.run()
