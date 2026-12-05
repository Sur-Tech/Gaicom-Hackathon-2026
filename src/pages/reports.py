"""Reports page: sales by day, top items, margin per item."""

from __future__ import annotations

import altair as alt
import pandas as pd
import streamlit as st

from src import ui
from src.core import db
from src.modules.reports import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

with db.session() as s:
    labels = (s.get(db.Business, business_id).config or {}).get("labels", {})
JOBS = labels.get("jobs", "Jobs").lower()
OFFERING = labels.get("offering", "Item")
SUPPLIES = labels.get("supplies", "supplies").lower()

# Charts in black and grey: black marks on white, quiet axes, no gridlines, values labeled directly.
INK, MUTED, QUIET, AXIS = "#000000", "#666666", "#C8C8C8", "#EAEAEA"


def style(chart: alt.Chart) -> alt.Chart:
    return (chart.configure_view(stroke=None)
            .configure_axis(labelColor=MUTED, titleColor=MUTED, grid=False, domainColor=AXIS, tickColor=AXIS,
                            labelFont="Inter", titleFont="Inter", labelFontSize=12, labelPadding=6)
            .configure(font="Inter", background="transparent"))


ui.page_header("Reports", f"How sales are going and which {OFFERING.lower()}s actually make money.")

days = st.segmented_control("Period", [7, 14, 30], default=7, format_func=lambda d: f"Last {d} days",
                            label_visibility="collapsed") or 7
ui.gap(8)
daily = logic.sales_by_day(business_id, days)
total = sum(d["sales"] for d in daily)
n_jobs = sum(d["jobs"] for d in daily)
best = max(daily, key=lambda d: d["sales"])
ui.metrics([
    ui.Metric("Sales", ui.money(total), f"Last {days} days"),
    ui.Metric(JOBS.capitalize(), str(n_jobs), f"{n_jobs / days:.1f} a day on average" if n_jobs else "None yet"),
    ui.Metric("Average ticket", ui.money(total / n_jobs) if n_jobs else "–", f"Per {labels.get('job', 'order').lower()}"),
    ui.Metric("Best day", ui.day(best["day"]) if best["sales"] else "–",
              f"{ui.money(best['sales'])} in sales" if best["sales"] else "No sales yet"),
])

# --- sales by day --------------------------------------------------------------------
ui.section("Sales by day", f"From {JOBS} that weren’t cancelled. Hover a bar for the details.")
df = pd.DataFrame(daily)
df["label"] = df["day"].map(ui.day)
df["value"] = df["sales"].map(lambda v: f"${v:,.0f}" if v else "")
df["day"] = pd.to_datetime(df["day"])
direct = days <= 14
if not total:
    ui.empty_state(f"No sales in the last {days} days.", f"They’ll show up here as {JOBS} come in.")
else:
    base = alt.Chart(df).encode(
        x=alt.X("day:T", title=None, axis=alt.Axis(format="%a %-d", labelAngle=0, tickCount=min(days, 7), ticks=False)),
        tooltip=[alt.Tooltip("label:N", title="Day"), alt.Tooltip("sales:Q", title="Sales", format="$,.2f"),
                 alt.Tooltip("jobs:Q", title=JOBS.capitalize())])
    bars = base.mark_bar(color=INK, cornerRadiusTopLeft=3, cornerRadiusTopRight=3,
                         size=28 if days <= 7 else 18 if days <= 14 else 9
                         ).encode(y=alt.Y("sales:Q", title=None,
                                          axis=None if direct else alt.Axis(format="$,.0f", tickCount=4, domain=False)))
    chart = bars + base.mark_text(dy=-8, color=INK, fontSize=12, fontWeight=500).encode(y="sales:Q", text="value:N") \
        if direct else bars
    st.altair_chart(style(chart.properties(height=240)), width="stretch")
    with st.expander("See the numbers"):
        st.dataframe(df[["label", "sales", "jobs"]].rename(columns={"label": "Day", "sales": "Sales",
                                                                     "jobs": JOBS.capitalize()}),
                     hide_index=True, width="stretch",
                     column_config={"Sales": st.column_config.NumberColumn(format="$%.2f")})

ui.gap(40)
left, right = st.columns([1, 1], gap="large")

# --- top items -----------------------------------------------------------------------
with left:
    ui.section("Best sellers", f"Last {days} days, by number sold.")
    top = logic.top_items(business_id, days, 8)
    if top:
        st.dataframe(top, hide_index=True, width="stretch",
                     column_config={"name": OFFERING, "qty": st.column_config.ProgressColumn(
                         "Sold", format="%d", min_value=0, max_value=max(t["qty"] for t in top), width="small"),
                         "sales": st.column_config.NumberColumn("Sales", format="$%.2f")})
    else:
        ui.empty_state("No sales in this period.", "Pick a longer period above, or check back after tonight.")

# --- margins -------------------------------------------------------------------------
with right:
    target = logic.target_margin(business_id)
    rows = [r for r in logic.margins(business_id) if r["has_recipe"]]
    low = [r for r in rows if r["low"]]
    ui.section(f"Margin per {OFFERING.lower()}",
               f"Price minus the {SUPPLIES} in its recipe. Your target is {target:.0%} or more.")
    if low:
        st.markdown(f'<div class="ba-hint tight">{ui.urgent(f"{len(low)} below target")} · '
                    f'{", ".join(r["name"] for r in low)}. A small price bump or a lighter recipe would fix it.</div>',
                    unsafe_allow_html=True)
    mdf = pd.DataFrame(rows)
    if mdf.empty:
        ui.empty_state(f"No recipes yet.", f"Add what goes into each {OFFERING.lower()} to see its margin.")
    else:
        mdf["pct"] = (mdf["margin"] * 100).round(1)
        mdf["label"] = mdf["pct"].map(lambda v: f"{v:.0f}%")
        mdf["status"] = mdf["low"].map({True: "Below target", False: "On target"})
        mdf["label_x"] = mdf["pct"].clip(lower=target * 100)   # labels start past the target line
        base = alt.Chart(mdf).encode(
            y=alt.Y("name:N", sort=alt.EncodingSortField("margin", order="ascending"), title=None,
                    axis=alt.Axis(labelLimit=200, ticks=False, domain=False, labelColor=INK)),
            tooltip=[alt.Tooltip("name:N", title=OFFERING), alt.Tooltip("price:Q", title="Price", format="$.2f"),
                     alt.Tooltip("cost:Q", title="Cost", format="$.2f"),
                     alt.Tooltip("profit:Q", title="Profit each", format="$.2f"),
                     alt.Tooltip("pct:Q", title="Margin %"), alt.Tooltip("status:N", title="Status")])
        bars = base.mark_bar(cornerRadiusTopRight=3, cornerRadiusBottomRight=3, size=14).encode(
            x=alt.X("pct:Q", title=None, scale=alt.Scale(domain=[0, 112]), axis=None),
            color=alt.condition("datum.low", alt.value(INK), alt.value(QUIET)))
        rule = alt.Chart(pd.DataFrame({"t": [target * 100]})).mark_rule(color=INK, strokeDash=[3, 3]).encode(x="t:Q")
        text = base.mark_text(align="left", dx=6, fontSize=12, fontWeight=500).encode(
            x="label_x:Q", text=alt.Text("label:N"),
            color=alt.condition("datum.low", alt.value(INK), alt.value(MUTED)))
        st.altair_chart(style((bars + rule + text).properties(height=26 * len(mdf) + 10)), width="stretch")
        st.caption(f"The dashed line is your {target:.0%} target. Black bars are below it.")
        with st.expander("See the numbers"):
            st.dataframe(mdf[["name", "price", "cost", "profit", "pct", "status"]], hide_index=True, width="stretch",
                         column_config={"name": OFFERING,
                                        "price": st.column_config.NumberColumn("Price", format="$%.2f"),
                                        "cost": st.column_config.NumberColumn("Cost", format="$%.2f"),
                                        "profit": st.column_config.NumberColumn("Profit each", format="$%.2f"),
                                        "pct": st.column_config.NumberColumn("Margin", format="%.1f%%"),
                                        "status": "Status"})
