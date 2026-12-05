"""Inventory page: stock, low-stock reorders, deliveries, shelf photo counts, sold-out items."""

from __future__ import annotations

from datetime import datetime
from html import escape
from pathlib import Path

import streamlit as st

from src import ui
from src.core import db
from src.core.llm import LLMError
from src.modules.inventory import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

labels = logic.labels(business_id)
SUPPLY, SUPPLIES = labels.get("supply", "Supply"), labels.get("supplies", "Supplies")
OFFERING = labels.get("offering", "Item")
UPLOADS = Path(db.ROOT) / "data" / "uploads"

ui.flash("inv_flash")

lines = logic.stock(business_id)
low = [x for x in lines if x.low]
pending_orders = logic.on_order(business_id)

ui.page_header(SUPPLIES, f"Stock drops on its own as {labels.get('jobs', 'jobs').lower()} come in. "
                         "Reorders wait for your OK.")
ui.metrics([
    ui.Metric("Tracked", str(len(lines)), f"{SUPPLIES} with a count"),
    ui.Metric("Running low", str(len(low)),
              ui.sentence(ui.join_names([x.name for x in low], limit=2)) if low else "Everything is stocked",
              urgent=bool(low)),
    ui.Metric("Value on hand", ui.money(sum(x.value for x in lines)), "At what you paid"),
    ui.Metric("On order", str(len(pending_orders)), "Waiting for delivery" if pending_orders else "Nothing on the way"),
])

tab_stock, tab_snap, tab_out = st.tabs(["Stock", "Snap the shelf", "Sold out"])


# --- stock + reorders ----------------------------------------------------------------

def low_section() -> None:
    ui.section("Running low", "At or below the reorder point. Nothing is ordered until you approve it.")
    if not low:
        ui.empty_state("Everything is stocked.",
                       f"When {SUPPLIES.lower()} drop to their reorder point they show up here.")
        return
    ui.rows([ui.row(x.name, escape(x.supplier or "No supplier"),
                    f"<b>{escape(logic.qty_text(x.qty, x.unit))}</b> left · reorder at {x.reorder_point:g}")
             for x in low])

    drafts: list[logic.ReorderDraft] | None = st.session_state.get("reorder_drafts")
    waiting = logic.already_ordered(business_id)
    if waiting:
        names = [x.name for x in low if x.id in waiting]
        if names:
            st.caption(f"Already ordered or waiting for your OK: {', '.join(names)}.")
    if not drafts:
        if all(x.id in waiting for x in low):
            return
        if st.button("Draft reorder emails", type="primary", key="draft_reorder"):
            with st.spinner("Writing to your suppliers…"):
                st.session_state["reorder_drafts"] = [logic.write_email(business_id, d)
                                                      for d in logic.reorder_groups(business_id)]
            st.rerun()
        return

    ui.gap(8)
    for i, d in enumerate(drafts):
        with st.container(key=f"box_draft_{i}"):
            ui.item(f"To {d.supplier}", escape(d.email_to or "No email on file") + f" · <b>{ui.money(d.total)}</b>")
            st.caption(" · ".join(f"{logic.qty_text(x['qty'], x['unit'])} {x['name']}" for x in d.lines))
            if not d.ai_written:
                st.caption("The assistant is off, so this is a template. Edit it as you like.")
            d.email = st.text_area("Email", d.email, height=200, key=f"draft_email_{i}",
                                   label_visibility="collapsed")
    send, discard = st.columns(2)
    if send.button("Send for approval", type="primary", width="stretch"):
        made = [logic.propose_reorder(business_id, d) for d in drafts]
        st.session_state.pop("reorder_drafts")
        auto = sum(a.status != "pending" for a in made)
        waiting_n = len(made) - auto
        st.session_state["inv_flash"] = (
            ("Reorder sent for your approval." if waiting_n == 1 else f"{waiting_n} reorders sent for your approval.")
            if waiting_n else "Sent.") + (f" {auto} under your limit went straight through." if auto else "")
        st.rerun()
    if discard.button("Discard", width="stretch"):
        st.session_state.pop("reorder_drafts")
        st.rerun()


def on_order_section() -> None:
    ui.section("On order", "Approved and sent. Mark each one received when it arrives.")
    if not pending_orders:
        ui.empty_state("Nothing on the way.", "Reorders you approve show up here until they arrive.")
        return
    for a in pending_orders:
        p = a.payload or {}
        items = ", ".join(f"{logic.qty_text(x['qty'], x.get('unit', ''))} {x.get('name', '')}"
                          for x in p.get("lines", []))
        try:
            sent_text = f" · sent {ui.clock(datetime.fromisoformat(p['sent_at']))}"
        except (KeyError, TypeError, ValueError):
            sent_text = ""
        with st.container(key=f"line_order_{a.id}"):
            ui.rows([ui.row(p.get("supplier", "Supplier"), escape(items),
                            f"<b>{ui.money(p.get('amount', 0))}</b>{sent_text}")])
            if st.button("Mark received", key=f"recv_{a.id}"):
                added = logic.receive(business_id, a.id)
                st.session_state["inv_flash"] = "Stock updated: " + ", ".join(f"{k} now {v:g}"
                                                                              for k, v in added.items())
                st.rerun()


with tab_stock:
    ui.gap(16)
    left, right = st.columns([3, 2], gap="large")
    with left:
        low_section()
    with right:
        on_order_section()

    ui.gap(32)
    ui.section(f"All {SUPPLIES.lower()}", "Counted by hand? Change the number in On hand, then save.")
    table = [{"id": x.id, "Name": x.name, "On hand": x.qty, "Unit": x.unit, "Reorder at": x.reorder_point,
              "Level": round(min(100.0, 50 * x.qty / x.reorder_point) if x.reorder_point else 100.0),
              "Supplier": x.supplier, "Unit cost": x.unit_cost} for x in lines]
    edited = st.data_editor(
        table, hide_index=True, width="stretch", key="stock_editor", height=35 * (len(table) + 1) + 3,
        disabled=[k for k in table[0] if k != "On hand"] if table else True,
        column_config={
            "id": None,
            "On hand": st.column_config.NumberColumn(min_value=0, step=0.5, format="%g"),
            "Reorder at": st.column_config.NumberColumn(format="%g"),
            "Level": st.column_config.ProgressColumn(help="On hand compared with twice the reorder point",
                                                     min_value=0, max_value=100, format="%d%%"),
            "Unit cost": st.column_config.NumberColumn(format="$%.2f"),
        })
    changed = {row["id"]: row["On hand"] for row, old in zip(edited, table) if row["On hand"] != old["On hand"]}
    if changed and st.button(f"Save {ui.plural(len(changed), 'count')}", type="primary"):
        logic.set_counts(business_id, changed, source="manual")
        st.session_state["inv_flash"] = f"Saved {ui.plural(len(changed), 'count')}."
        st.rerun()


# --- snap the shelf ------------------------------------------------------------------

with tab_snap:
    ui.gap(16)
    ui.section("Snap the shelf", f"Take a photo of a shelf or the walk-in. The assistant counts what it sees and "
                                 f"matches it to your {SUPPLIES.lower()}. You check every number before anything changes.")
    photo = st.file_uploader("Shelf photo", type=["jpg", "jpeg", "png", "webp"], key="shelf_photo")
    sample = Path(db.ROOT) / "src" / "seed" / "sample_shelf.jpg"
    if photo is None and sample.exists():
        if st.button("Use the sample photo"):
            st.session_state["shelf_path"] = str(sample)
    if photo is not None:
        UPLOADS.mkdir(parents=True, exist_ok=True)
        path = UPLOADS / f"shelf_{datetime.now():%Y%m%d_%H%M%S}_{Path(photo.name).name}"
        if st.session_state.get("shelf_upload_name") != photo.name:
            path.write_bytes(photo.getvalue())
            st.session_state.update(shelf_path=str(path), shelf_upload_name=photo.name, shelf_counts=None)

    shelf_path = st.session_state.get("shelf_path")
    if shelf_path:
        ui.gap(8)
        img, act = st.columns([2, 3], gap="large")
        img.image(shelf_path, width="stretch")
        with act:
            if st.button("Count it", type="primary"):
                with st.spinner("Counting what’s on the shelf…"):
                    try:
                        st.session_state["shelf_counts"] = logic.count_from_photo(business_id, shelf_path)
                    except LLMError as e:
                        st.error(str(e))
            counts = st.session_state.get("shelf_counts")
            if counts == []:
                ui.empty_state(f"Nothing in that photo matched your {SUPPLIES.lower()}.",
                               "Try a closer photo with the labels facing out.")
            elif counts:
                st.caption("Check the counts. Untick anything that’s wrong, or fix the number.")
                rows = st.data_editor(
                    [{"Use": True, **c} for c in counts], hide_index=True, width="stretch", key="shelf_editor",
                    disabled=["name", "unit", "current", "note"],
                    column_config={"supply_id": None, "name": SUPPLY, "current": "In the system",
                                   "counted": st.column_config.NumberColumn("Counted", min_value=0, format="%g"),
                                   "unit": "Unit", "note": "What it saw"})
                use = {r["supply_id"]: r["counted"] for r in rows if r["Use"]}
                if st.button(f"Update {ui.plural(len(use), SUPPLY.lower(), SUPPLIES.lower())}", type="primary",
                             disabled=not use):
                    changes = logic.set_counts(business_id, use, source="photo")
                    st.session_state.update(shelf_counts=None, shelf_path=None, shelf_upload_name=None,
                                            inv_flash=f"Updated {ui.plural(len(changes), 'count')} from the photo.")
                    st.rerun()


# --- sold out ------------------------------------------------------------------------

with tab_out:
    ui.gap(16)
    ui.section("Sold out", f"Ran out of something? Switch the {OFFERING.lower()} off (“86 it”) and the "
                           f"{labels.get('job', 'order').lower()} form won’t offer it until you switch it back on.")
    out = logic.sold_out(business_id)
    short = logic.cannot_make(business_id)
    cols = st.columns(2, gap="large")
    for n, o in enumerate(logic.offerings(business_id)):
        with cols[n % 2]:
            help_ = f"Short on {', '.join(short[o.id])}" if o.id in short else None
            is_out = st.toggle(o.name + (" · not enough stock" if o.id in short else ""), value=o.id in out,
                               key=f"86_{o.id}", help=help_)
            if is_out != (o.id in out):
                logic.set_sold_out(business_id, o.id, is_out)
                st.session_state["inv_flash"] = f"{o.name} is {'sold out' if is_out else 'back on the menu'}."
                st.rerun()
