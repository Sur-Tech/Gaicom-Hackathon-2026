"""Customers page (placeholder): the customer list, searchable. More coming."""

from __future__ import annotations

from html import escape

import streamlit as st

from src import ui
from src.modules.customers import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

ui.page_header("Customers", "Who comes in, and how to reach them. More is coming here soon.")
query = st.text_input("Search", key="filter_customers", placeholder="Name, phone, email or a note",
                      label_visibility="collapsed")
rows = logic.customers(business_id, query or "")
if not rows:
    ui.empty_state("No customers found." if query else "No customers yet.",
                   "Try other words." if query else "Customers you add will show up here.")
else:
    ui.rows([ui.row(p.name, escape(" · ".join(x for x in (p.phone, p.email) if x)), escape(p.notes or ""))
             for p in rows])
