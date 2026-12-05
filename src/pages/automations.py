"""Automations page: write a rule in English, confirm the plain-English version, save, run."""

from __future__ import annotations

from html import escape

import streamlit as st
from sqlalchemy import func, select

from src import ui
from src.core import db
from src.core.llm import LLMError
from src.modules.automations import logic

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

with db.session() as s:
    labels = (s.get(db.Business, business_id).config or {}).get("labels", {})
    # The first example uses this business's own most-used-up supply, so it fits any kind of business.
    first = s.execute(select(db.Supply.name, db.Supply.unit, db.Supply.reorder_point, db.Person.name)
                      .outerjoin(db.Person, db.Supply.supplier_id == db.Person.id)
                      .where(db.Supply.business_id == business_id)
                      .order_by((db.Supply.qty_on_hand / func.nullif(db.Supply.reorder_point, 0)))).first()

EXAMPLES = [
    (f"Every Friday at 2pm, if {first[0].lower()} is under {first[2]:g}"
     f"{' ' + first[1] if first[1] not in ('each', '') else ''}, draft a reorder"
     f"{' to ' + first[3] if first[3] else ''}") if first else "Every Friday at 2pm, draft a reorder of anything low",
    "Whenever something runs low, draft a reorder",
    "Every Monday at 9am, ask me to pay bills due this week",
    f"Every day at 4pm, if more than 5 {labels.get('jobs', 'orders').lower()} are open, remind me to call in extra help",
]

ui.flash("auto_flash")
ui.page_header("Automations", "Tell it what to do in your own words. You’ll see exactly what it understood "
                              "before anything is saved, and money still waits for your OK.")


def rule_html(d: dict) -> str:
    ifs = " and ".join(escape(x) for x in d["if"]) or "always"
    return (f'<div class="ba-rule"><div><span>When</span>{escape(ui.sentence(d["when"]))}</div>'
            f'<div><span>If</span>{ui.sentence(ifs)}</div>'
            f'<div><span>Then</span>{escape(ui.sentence(d["then"]))}</div></div>')


# --- new automation ------------------------------------------------------------------

with st.container(key="newauto"):
    ui.section("New automation", "Write it the way you’d tell a manager. Or start from an example.")
    nonce = st.session_state.get("auto_nonce", 0)
    example = st.pills("Examples", EXAMPLES, label_visibility="collapsed", key=f"auto_ex_{nonce}")
    text = st.text_area("Your rule", value=example or "", key=f"auto_text_{nonce}_{example}", height=96,
                        placeholder=EXAMPLES[0], label_visibility="collapsed")
    draft = st.session_state.get("auto_draft")
    if draft is None or draft[0] != text:
        if st.button("Turn it into a rule", type="primary", disabled=not text.strip()):
            with st.spinner("Working out what you mean…"):
                try:
                    st.session_state["auto_draft"] = (text, logic.parse_rule(business_id, text))
                except (LLMError, logic.AutomationError) as e:
                    st.session_state.pop("auto_draft", None)
                    st.warning(str(e))
                else:
                    st.rerun()
    else:
        _, rule = draft
        st.markdown('<div class="ba-hint tight">Here’s what I understood:</div>', unsafe_allow_html=True)
        st.markdown(rule_html(logic.describe(business_id, rule)), unsafe_allow_html=True)
        save, again = st.columns(2)
        if save.button("Yes, save it", type="primary", width="stretch"):
            logic.save(business_id, text, rule)
            st.session_state.pop("auto_draft")
            st.session_state["auto_nonce"] = nonce + 1
            st.session_state["auto_flash"] = "Saved. It will run on its own from now on."
            st.rerun()
        if again.button("Not quite, I’ll reword it", width="stretch"):
            st.session_state.pop("auto_draft")
            st.rerun()


# --- saved automations ---------------------------------------------------------------

ui.gap(40)
autos = logic.list_all(business_id)
ui.section("Your automations", f"{ui.plural(len(autos), 'rule')}. Switch one off any time." if autos
           else "Rules you save show up here.")
if not autos:
    ui.empty_state("No automations yet.", "Pick an example above to try your first one.")

results = st.session_state.setdefault("auto_results", {})
grid = st.columns(2, gap="medium")
for i, a in enumerate(autos):
    with grid[i % 2], st.container(key=f"box_auto_{a.id}"):
        top, toggle = st.columns([5, 1], vertical_alignment="top")
        top.markdown(f'<div class="ba-quote">“{escape(a.description)}”</div>', unsafe_allow_html=True)
        on = toggle.toggle("On", value=a.enabled, key=f"auto_on_{a.id}")
        if on != a.enabled:
            logic.set_enabled(business_id, a.id, on)
            st.rerun()
        st.markdown(rule_html(logic.describe(business_id, logic.rule_of(a))), unsafe_allow_html=True)
        buttons = st.container(horizontal=True, gap="small")
        if buttons.button("Run now", key=f"auto_run_{a.id}"):
            results[a.id] = logic.run(business_id, a.id)
        if buttons.button("Delete", key=f"auto_del_{a.id}", type="tertiary"):
            logic.delete(business_id, a.id)
            results.pop(a.id, None)
            st.rerun()
        if r := results.get(a.id):
            ui.rows([ui.row(found, "", ui.pill("Yes", "black") if ok else ui.pill("No", "outline"))
                     for ok, found in r.checks])
            st.markdown(f"**{r.did}**" if r.met else r.did)

if runs := logic.last_runs(business_id, 10):
    ui.gap(24)
    with st.expander("Recent runs"):
        st.dataframe([{"When": r["at"].strftime("%a %I:%M %p").replace(" 0", " "), "Why": r.get("reason", ""),
                       "Acted": "Yes" if r.get("met") else "No", "Result": r.get("did", "")} for r in runs],
                     hide_index=True, width="stretch")
