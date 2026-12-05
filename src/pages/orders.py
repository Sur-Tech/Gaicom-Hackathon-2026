"""Orders page: the kitchen queue (ranked tickets, one big button each) + the new-order form."""

from __future__ import annotations

from datetime import datetime, timedelta
from html import escape

import streamlit as st

from src import ui
from src.core import db
from src.modules.orders import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

with db.session() as s:
    config = s.get(db.Business, business_id).config or {}
labels = config.get("labels", {})
JOB, JOBS = labels.get("job", "Job"), labels.get("jobs", "Jobs")
CHANNEL_NAMES = {"walk_in": "Walk-in", "phone": "Phone", "web": "Web"}
BUTTON = {"new": "Start", "in_progress": "Mark ready"}
clock = ui.clock


def mins(td: timedelta) -> int:
    return int(td.total_seconds() // 60)


ui.flash("orders_flash")
ui.page_header(JOBS, f"Ranked so small {JOBS.lower()} don’t get stuck behind big ones. Updates every 30 seconds.")


# --- queue ---------------------------------------------------------------------------

@st.fragment(run_every="30s")
def numbers_panel() -> None:
    now = datetime.now()
    queue = logic.kitchen_queue(business_id, now)
    cooking = sum(j.status == "in_progress" for j in queue)
    late = sum(j.late for j in queue)
    longest = max((mins(now - j.created_at) for j in queue), default=0)
    ui.metrics([
        ui.Metric(f"Open {JOBS.lower()}", str(len(queue)),
                  f"{len(queue) - cooking} waiting to start" if queue else "Nothing waiting"),
        ui.Metric("Being made", str(cooking), "Right now"),
        ui.Metric("Longest wait", f"{longest} min" if queue else "–", "Since it was placed" if queue else "No one waiting"),
        ui.Metric("Running late", str(late), "Past the promised time" if late else "All on time", urgent=bool(late)),
    ])


@st.fragment(run_every="30s")
def queue_panel() -> None:
    now = datetime.now()
    queue = logic.kitchen_queue(business_id, now)
    cooking = sum(j.status == "in_progress" for j in queue)
    ui.section("Queue", "Top of the list goes first.")
    if not queue:
        ui.empty_state("The queue is clear.", f"New {JOBS.lower()} land here, ranked automatically.")
    for rank, j in enumerate(queue, 1):
        ticket(j, now, rank - cooking)
        ui.gap(4)

    if done := logic.recent_done(business_id):
        ui.gap(8)
        with st.expander(f"Finished today · {len(done)} most recent"):
            st.dataframe(
                [{"#": j.id, "Customer": j.customer, "Items": ", ".join(f"{q}× {n}" for n, q in j.items),
                  "Total": j.total, "Placed": clock(j.created_at),
                  "Status": "Done" if j.status == "done" else ui.sentence(j.status.replace("_", " "))}
                 for j in done],
                hide_index=True, width="stretch",
                column_config={"#": st.column_config.NumberColumn(width="small"),
                               "Total": st.column_config.NumberColumn(format="$%.2f")})


def ticket(j, now: datetime, place: int) -> None:
    with st.container(key=f"box_ticket_{j.status}_{j.id}"):
        text, action = st.columns([3, 2], vertical_alignment="center", gap="medium")
        ready_mins = mins(j.ready_at - now)
        next_up = "Being made" if j.status == "in_progress" else ("Up next" if place == 1 else f"#{place} in line")
        items = "".join(f"<div><b>{q}×</b>{escape(n)}</div>" for n, q in j.items)
        times = [f"Waiting <b>{mins(now - j.created_at)} min</b>",
                 f"Promised <b>{clock(j.promised)}</b>",
                 f"Ready <b>~{clock(j.ready_at)}</b>" + (f" (in {ready_mins} min)" if ready_mins > 0 else "")]
        if j.late:
            times.append(ui.urgent("Running late"))
        text.markdown(
            f'<div class="ba-ticket-top"><span class="ba-ticket-no">#{j.id}</span>'
            f'<span class="ba-ticket-who">{escape(j.customer)}</span>{ui.status_pill(j.status)}</div>'
            f'<div class="ba-item-meta">{CHANNEL_NAMES.get(j.channel, j.channel)} · {next_up}</div>'
            f'<div class="ba-ticket-items">{items}</div>'
            f'<div class="ba-ticket-times">{"".join(f"<span>{t}</span>" for t in times)}</div>',
            unsafe_allow_html=True)
        if action.button(BUTTON[j.status], key=f"go_{j.status}_{j.id}", type="primary", width="stretch"):
            new = logic.advance(business_id, j.id)
            st.session_state["orders_flash"] = (f"#{j.id} is ready for {j.customer}." if new == "done"
                                                else f"Started #{j.id}.")
            st.rerun()
        if action.button("Cancel", key=f"cancel_{j.id}", type="tertiary", width="stretch"):
            logic.set_status(business_id, j.id, "cancelled")
            st.session_state["orders_flash"] = f"Cancelled #{j.id}. Its ingredients went back on the shelf."
            st.rerun()


# --- new order form ------------------------------------------------------------------

def new_order_form() -> None:
    form = st.session_state.setdefault("order_form", 0)   # bump to clear the form
    k = lambda name: f"{name}_{form}"                     # noqa: E731

    ui.section(f"New {JOB.lower()}", "Pick what they want. The queue and stock update on their own.")

    people = logic.customers(business_id)
    names = {p.id: p.name for p in people}
    customer_id = st.selectbox(labels.get("customer", "Customer"), [None] + list(names), key=k("customer"),
                               format_func=lambda i: "New or walk-in customer" if i is None else names[i])
    new_name = None
    if customer_id is None:
        new_name = st.text_input("Name (optional)", key=k("new_name"), placeholder="e.g. Sam")

    channel = st.segmented_control("How it came in", list(CHANNEL_NAMES), key=k("channel"),
                                   format_func=CHANNEL_NAMES.get, default="walk_in") or "walk_in"

    offerings = logic.menu(business_id)
    sold_out = logic.out_of_stock_ids(business_id)
    available = {o.id: o for o in offerings if o.id not in sold_out}
    picked = st.multiselect(labels.get("offerings", "Items"), list(available), key=k("items"),
                            format_func=lambda i: f"{available[i].name} · ${available[i].price:,.2f}",
                            placeholder="Search the " + labels.get("offerings", "menu").lower())
    if sold_out:
        gone = [o.name for o in offerings if o.id in sold_out]
        st.caption(f"Sold out today: {', '.join(gone)}. You can change this on the "
                   f"{labels.get('supplies', 'Inventory')} page.")

    qty = {}
    if picked:
        cols = st.columns(2)
        for n, oid in enumerate(picked):
            qty[oid] = cols[n % 2].number_input(available[oid].name, min_value=1, max_value=200, value=1,
                                                step=1, key=k(f"qty_{oid}"))

    when = st.segmented_control("Ready by", ["ASAP", "Set a time"], default="ASAP", key=k("when"))
    pickup = None
    if when == "Set a time":
        default = (datetime.now() + timedelta(minutes=45)).replace(second=0, microsecond=0)
        t = st.time_input("Time", value=default.time(), step=timedelta(minutes=5), key=k("time"))
        pickup = datetime.combine(datetime.now().date(), t)

    total = sum(available[i].price * q for i, q in qty.items())
    if qty:
        cook = logic.cook_minutes([(available[i].prep_minutes, q) for i, q in qty.items()])
        wait = logic.estimated_wait(business_id, cook)
        st.markdown(f'<div class="ba-total"><span>Total <b>{ui.money(total)}</b></span>'
                    f'<span>Ready in about <b>{wait} min</b> · {clock(datetime.now() + timedelta(minutes=wait))}'
                    f'</span></div>', unsafe_allow_html=True)

    if st.button(f"Place {JOB.lower()}", type="primary", width="stretch", disabled=not qty, key=k("place")):
        try:
            job_id = logic.create_order(business_id, qty, channel=channel, customer_id=customer_id,
                                        new_customer=new_name, pickup=pickup)
        except logic.OrderError as e:
            st.error(str(e))
        else:
            st.session_state["orders_flash"] = f"{JOB} #{job_id} placed. {ui.money(total)}."
            st.session_state["order_form"] = form + 1
            st.rerun()
    if not qty:
        st.caption("Add at least one item to place it.")


numbers_panel()
left, right = st.columns([3, 2], gap="large")
with left:
    queue_panel()
with right:
    new_order_form()
