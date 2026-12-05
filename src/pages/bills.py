"""Bills page: read an invoice with AI, confirm it, see what's due, pay through approvals."""

from __future__ import annotations

from datetime import date, timedelta
from html import escape
from pathlib import Path

import streamlit as st

from src import ui
from src.core import db
from src.core.llm import LLMError
from src.modules.bills import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

SAMPLE = Path(db.ROOT) / "src" / "seed" / "sample_invoice.png"

ui.flash("bills_flash")


def due_text(d: date | None) -> str:
    """Relative due date; urgent (dot + bold) when it's late or within two days."""
    text = ui.relative_day(d)
    return ui.urgent(text) if d is not None and (d - date.today()).days <= 2 else escape(text)


s = logic.summary(business_id)
ui.page_header("Bills", "Snap an invoice and the assistant fills it in. Nothing is paid until you approve it.")
ui.metrics([
    ui.Metric("Unpaid", ui.money(s["unpaid_total"]), "Everything still owed"),
    ui.Metric("Due in 7 days", ui.money(s["due_7_days"]), "Coming up this week"),
    ui.Metric("Overdue", str(len(s["overdue"])),
              "Past the due date" if s["overdue"] else "Nothing late", urgent=bool(s["overdue"])),
    ui.Metric("Paid so far", ui.money(s["paid_total"]), "Through approvals"),
])


# --- upload + confirm ----------------------------------------------------------------

def add_bill_section() -> None:
    ui.section("Add a bill", "A photo or PDF of the invoice. You check every field before it’s saved.")
    up = st.file_uploader("Invoice", type=["png", "jpg", "jpeg", "webp", "pdf"], label_visibility="collapsed",
                          key=f"inv_upload_{st.session_state.get('inv_nonce', 0)}")
    if up is not None and st.session_state.get("inv_name") != up.name:
        st.session_state.update(inv_path=str(logic.save_upload(up.name, up.getvalue())), inv_name=up.name,
                                inv_fields=None)
    if up is None and SAMPLE.exists() and not st.session_state.get("inv_path"):
        if st.button("Use the sample invoice"):
            st.session_state.update(inv_path=str(SAMPLE), inv_name=SAMPLE.name, inv_fields=None)
            st.rerun()

    path = st.session_state.get("inv_path")
    if not path:
        return
    if not path.lower().endswith(".pdf"):
        with st.expander("The invoice", expanded=st.session_state.get("inv_fields") is None):
            st.image(path, width="stretch")
    else:
        st.caption(f"PDF: {Path(path).name}")

    fields: logic.Extracted | None = st.session_state.get("inv_fields")
    if fields is None:
        c1, c2 = st.columns(2)
        if c1.button("Read it for me", type="primary", width="stretch"):
            with st.spinner("Reading the invoice…"):
                try:
                    st.session_state["inv_fields"] = logic.extract_invoice(business_id, path)
                except LLMError as e:
                    st.error(str(e))
                    return
            st.rerun()
        if c2.button("Type it in myself", width="stretch"):
            st.session_state["inv_fields"] = logic.Extracted("", None, None, "other")
            st.rerun()
        return

    known = logic.known_vendor(business_id, fields.vendor) if fields.vendor else None
    if fields.note:
        st.caption(fields.note + (f" · invoice {fields.invoice_number}" if fields.invoice_number else ""))
    with st.form("confirm_bill", border=False):
        vendor = st.text_input("From", fields.vendor)
        if known and known != fields.vendor:
            st.caption(f"Matches your supplier **{known}**, so it will be saved under that name.")
        c1, c2 = st.columns(2)
        amount = c1.number_input("Amount ($)", min_value=0.0, value=float(fields.amount or 0), step=1.0,
                                 format="%.2f")
        due = c2.date_input("Due", value=fields.due_date or date.today() + timedelta(days=14),
                           format="MM/DD/YYYY")
        category = st.selectbox("Category", logic.CATEGORIES, index=logic.CATEGORIES.index(fields.category),
                                format_func=ui.sentence)
        save = st.form_submit_button("Looks right, save it", type="primary")
    if save:
        name = known if known and vendor == fields.vendor else vendor
        try:
            logic.save_bill(business_id, name, amount, due, category,
                            source_file=None if path == str(SAMPLE) else path)
        except logic.BillError as e:
            st.error(str(e))
            return
        for k in ("inv_path", "inv_name", "inv_fields"):
            st.session_state.pop(k, None)
        st.session_state["inv_nonce"] = st.session_state.get("inv_nonce", 0) + 1
        st.session_state["bills_flash"] = f"Saved. {name}, {ui.money(amount)}."
        st.rerun()
    if st.button("Start over", type="tertiary"):
        for k in ("inv_path", "inv_name", "inv_fields"):
            st.session_state.pop(k, None)
        st.session_state["inv_nonce"] = st.session_state.get("inv_nonce", 0) + 1
        st.rerun()


# --- due soon ------------------------------------------------------------------------

def due_section() -> None:
    ui.section("Due soon", "Pay sends a request to your approvals. Nothing leaves until you say so.")
    unpaid = logic.bills(business_id)
    if not unpaid:
        ui.empty_state("You don’t owe anything right now.", "Add a bill on the left and it will show up here.")
        return
    waiting = logic.pending_payment_ids(business_id)
    for b in unpaid:
        with st.container(key=f"line_bill_{b.id}"):
            text, act = st.columns([3, 1], vertical_alignment="center")
            text.markdown(ui.row(b.vendor or "Unknown", ui.pill(ui.sentence(b.category or "other"))
                                 + f"<b class='ba-num'>{ui.money(b.amount)}</b>", due_text(b.due_date)),
                          unsafe_allow_html=True)
            if b.id in waiting:
                act.caption("Waiting for your OK")
            elif act.button("Pay", key=f"pay_{b.id}", width="stretch"):
                try:
                    a = logic.propose_payment(business_id, b.id)
                except logic.BillError as e:
                    st.error(str(e))
                else:
                    st.session_state["bills_flash"] = ("Paid. It was under your auto-approve limit."
                                                       if a.status == "done" else "Payment sent for your approval.")
                    st.rerun()


left, right = st.columns([1, 1], gap="large")
with left:
    add_bill_section()
with right:
    due_section()

if paid := logic.bills(business_id, status="paid"):
    ui.gap(24)
    with st.expander(f"Paid · {len(paid)}"):
        st.dataframe([{"From": p.vendor, "Amount": p.amount, "Due": ui.day(p.due_date) if p.due_date else "",
                       "Category": ui.sentence(p.category or "other")}
                      for p in paid], hide_index=True, width="stretch",
                     column_config={"Amount": st.column_config.NumberColumn(format="$%.2f")})
