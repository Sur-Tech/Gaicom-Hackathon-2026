"""Staff page: this week's shift grid, add a shift, staffing suggestion from job volume."""

from __future__ import annotations

from datetime import date, time, timedelta

import streamlit as st

from src import ui
from src.core import db
from src.modules.staff import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

with db.session() as s:
    labels = (s.get(db.Business, business_id).config or {}).get("labels", {})
STAFF = labels.get("staff", "Staff")
JOBS = labels.get("jobs", "jobs").lower()

ui.flash("staff_flash")
ui.page_header(STAFF, f"Who’s working, and how many people each day really needs based on your {JOBS}.")

offset = st.session_state.setdefault("week_offset", 0)
start = logic.week_start() + timedelta(weeks=offset)
grid = logic.week_grid(business_id, start)
team = logic.team(business_id)
day_cols = [k for k in (grid[0] if grid else {}) if k not in ("Name", "Hours")]
covered = sum(any(r.get(k) for r in grid) for k in day_cols)
ui.metrics([
    ui.Metric("On the team", str(len(team)), "People you can schedule"),
    ui.Metric("Hours this week", f"{sum(r.get('Hours') or 0 for r in grid):g}", "Across all shifts"),
    ui.Metric("Days covered", f"{covered} of {len(day_cols) or 7}",
              "Every day has someone" if day_cols and covered == len(day_cols) else "Some days have no one yet",
              urgent=bool(day_cols) and covered < len(day_cols)),
])

# --- the week ------------------------------------------------------------------------
head, nav = st.columns([3, 2], vertical_alignment="bottom")
with head:
    ui.section(f"Week of {start:%B} {start.day}", "This week" if offset == 0 else
               ("Next week" if offset == 1 else "Last week" if offset == -1 else f"{abs(offset)} weeks "
                + ("ahead" if offset > 0 else "ago")))
with nav, st.container(horizontal=True, horizontal_alignment="right", gap="small"):
    if st.button("Previous week", type="tertiary", key="wk_prev"):
        st.session_state["week_offset"] -= 1
        st.rerun()
    if offset != 0 and st.button("This week", type="tertiary", key="wk_now"):
        st.session_state["week_offset"] = 0
        st.rerun()
    if st.button("Next week", type="tertiary", key="wk_next"):
        st.session_state["week_offset"] += 1
        st.rerun()

if grid:
    today_col = next((k for k in day_cols if offset == 0 and k.endswith(f" {date.today().day}")
                      and k[:3] == date.today().strftime("%a")), None)
    st.dataframe(grid, hide_index=True, width="stretch",
                 column_config={k: st.column_config.TextColumn(k + (" · today" if k == today_col else ""))
                                for k in day_cols}
                 | {"Hours": st.column_config.NumberColumn(format="%g h")})
else:
    ui.empty_state(f"No {STAFF.lower()} yet.", "Add people to the team first, then schedule their shifts here.")

ui.gap(40)
left, right = st.columns([2, 3], gap="large")
with left:
    ui.section("Add a shift", "Pick a person, a day and the hours.")
    people = {p.id: p.name for p in team}
    with st.form("add_shift", border=False):
        who = st.selectbox("Who", list(people), format_func=people.get)
        day = st.date_input("Day", value=max(date.today(), start), format="MM/DD/YYYY")
        c1, c2 = st.columns(2)
        t1 = c1.time_input("Start", time(11), step=timedelta(minutes=30))
        t2 = c2.time_input("End", time(19), step=timedelta(minutes=30))
        if st.form_submit_button("Add shift", type="primary") and who:
            try:
                logic.add_shift(business_id, who, day, t1, t2)
                st.session_state["staff_flash"] = f"Added {people[who]} on {ui.day(day)}."
                st.rerun()
            except logic.StaffError as e:
                st.error(str(e))

with right:
    ui.section("Suggested staffing", f"From the last 4 weeks of {JOBS}: how many usually come in each weekday, "
                                     "and when it’s busiest.")
    plans = logic.suggest(business_id)
    st.dataframe([{"Day": p.weekday, f"Avg {JOBS}": p.avg_jobs,
                   "Busiest": f"{p.busiest_hour % 12 or 12} {'PM' if p.busiest_hour >= 12 else 'AM'}"
                   if p.busiest_hour is not None else "–",
                   "People": p.people,
                   "Shift": f"{p.shift_start % 12 or 12} {'PM' if p.shift_start >= 12 else 'AM'} – "
                            f"{p.shift_end % 12 or 12} {'PM' if p.shift_end % 24 >= 12 else 'AM'}"} for p in plans],
                 hide_index=True, width="stretch",
                 column_config={f"Avg {JOBS}": st.column_config.NumberColumn(format="%.1f")})
    if st.button(f"Fill the week of {start:%b} {start.day} with this"):
        try:
            n = logic.apply_suggestion(business_id, start)
        except logic.StaffError as e:
            st.error(str(e))
        else:
            st.session_state["staff_flash"] = (f"Added {ui.plural(n, 'shift')}. Days that already had shifts "
                                               "were left alone." if n else "Every day that week already has shifts.")
            st.rerun()
