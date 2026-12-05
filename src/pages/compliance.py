"""Compliance page: licenses, inspections and other deadlines."""

from __future__ import annotations

from datetime import date, timedelta
from html import escape

import streamlit as st

from src import ui
from src.modules.compliance import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

ui.flash("comp_flash")

people = logic.people(business_id)
open_tasks = logic.tasks(business_id)
today = date.today()
overdue = [t for t in open_tasks if t.due_date and t.due_date < today]
month = [t for t in open_tasks if t.due_date and today <= t.due_date <= today + timedelta(days=30)]

ui.page_header("Compliance", "Licenses, inspections and anything else with a deadline.")
ui.metrics([
    ui.Metric("Open", str(len(open_tasks)), "Still to do"),
    ui.Metric("Due in 30 days", str(len(month)),
              f"Next: {ui.relative_day(month[0].due_date)}" if month else "Nothing this month"),
    ui.Metric("Overdue", str(len(overdue)), "Past the deadline" if overdue else "Nothing late",
              urgent=bool(overdue)),
])

left, right = st.columns([3, 2], gap="large")
with left:
    ui.section("Deadlines", "Soonest first. Mark one done when it’s handled.")
    if not open_tasks:
        ui.empty_state("Nothing due. You’re all caught up.", "Add a license renewal or inspection on the right.")
    for t in open_tasks:
        days = (t.due_date - today).days if t.due_date else None
        when = ui.relative_day(t.due_date)
        with st.container(key=f"line_task_{t.id}"):
            text, act = st.columns([4, 1], vertical_alignment="center")
            text.markdown(ui.row(
                t.title,
                ui.pill(ui.sentence(t.kind)) + escape(people.get(t.assignee_id, "Unassigned")),
                ui.urgent(when) if days is not None and days <= 7 else escape(when)), unsafe_allow_html=True)
            if act.button("Done", key=f"done_{t.id}", width="stretch"):
                logic.complete(business_id, t.id)
                st.session_state["comp_flash"] = "Marked done. One less thing."
                st.rerun()

with right:
    ui.section("Add a deadline", "It shows up on the command center 30 days ahead.")
    with st.form("add_task", border=False, clear_on_submit=True):
        title = st.text_input("What", placeholder="e.g. Health inspection")
        due = st.date_input("Due", value=today + timedelta(days=30), format="MM/DD/YYYY")
        kind = st.selectbox("Kind", logic.KINDS, format_func=ui.sentence)
        who = st.selectbox("Who handles it", [None] + list(people),
                           format_func=lambda i: "Unassigned" if i is None else people[i])
        if st.form_submit_button("Add deadline", type="primary"):
            try:
                logic.add(business_id, title, due, kind, who)
                st.session_state["comp_flash"] = f"Added. {title} is on the calendar."
                st.rerun()
            except logic.ComplianceError as e:
                st.error(str(e))

if done := logic.tasks(business_id, status="done"):
    ui.gap(24)
    with st.expander(f"Done · {len(done)}"):
        st.dataframe([{"Task": t.title, "Kind": ui.sentence(t.kind), "Due": ui.day(t.due_date) if t.due_date else ""}
                      for t in done], hide_index=True, width="stretch")
