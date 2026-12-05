"""Ask BizAgent: chat with the AI, which answers from live data using module tools."""

from __future__ import annotations

import json
from html import escape

import streamlit as st

from src import ui
from src.core import agent, db
from src.core.llm import LLMError

business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")

with db.session() as s:
    cfg = s.get(db.Business, business_id).config or {}
labels = cfg.get("labels", {})
jobs = labels.get("jobs", "orders").lower()
supplies = labels.get("supplies", "supplies").lower()
EXAMPLES = [
    "What sold most this week?",
    "Are we low on anything?",
    f"How many {jobs} are open right now?",
    "Draft a reorder for everything that's low",
]

key = f"chat_{business_id}"
history: list[dict] = st.session_state.setdefault(key, [])

head, clear = st.columns([5, 1], vertical_alignment="top")
with head:
    ui.page_header("Ask BizAgent", "Answers come from your live numbers, never guesses. Anything that costs "
                                   "money becomes a request in your approvals.")
if history and clear.button("New chat", type="tertiary"):
    st.session_state[key] = []
    st.rerun()


def show_tools(calls: list[dict]) -> None:
    """A quiet line naming the lookups behind the answer, with the raw data one click away."""
    if not calls:
        st.markdown('<div class="ba-used">used: nothing, answered from the conversation</div>',
                    unsafe_allow_html=True)
        return
    names = ", ".join(dict.fromkeys(c["name"] for c in calls))
    st.markdown(f'<div class="ba-used">used: {escape(names)}</div>', unsafe_allow_html=True)
    with st.expander("Show the data"):
        for c in calls:
            args = ", ".join(f"{k}={v!r}" for k, v in c["args"].items())
            st.markdown(f"`{c['name']}({args})` · {c['seconds']}s")
            try:
                st.json(json.loads(c["result"]), expanded=False)
            except (ValueError, TypeError):
                st.code(c["result"][:2000])


for m in history:
    with st.chat_message(m["role"]):
        st.markdown(m["content"])
        if m["role"] == "assistant":
            show_tools(m.get("tools", []))

if st.session_state.pop("chat_example_used", False):
    st.session_state.pop("chat_example", None)    # safe: the pills widget isn't drawn yet this run
if not history:
    ui.empty_state("Ask anything about how tonight is going.",
                   "Type below, or start with one of these:")
    picked = st.pills("Examples", EXAMPLES, label_visibility="collapsed", key="chat_example")
else:
    picked = None

question = st.chat_input(f"Ask about {jobs}, sales, {supplies}…") or picked
if question:
    st.session_state["chat_example_used"] = True
    with st.chat_message("user"):
        st.markdown(question)
    with st.chat_message("assistant"):
        with st.spinner("Checking your numbers…"):
            try:
                reply = agent.chat(business_id, question, history=[{"role": m["role"], "content": m["content"]}
                                                                    for m in history])
            except LLMError as e:
                st.warning(str(e))
                st.stop()
        calls = [{"name": c.name, "args": c.args, "result": c.result, "seconds": c.seconds} for c in reply.tool_calls]
        st.markdown(reply.text)
        show_tools(calls)
    history += [{"role": "user", "content": question},
                {"role": "assistant", "content": reply.text, "tools": calls}]
    if any(c["name"].startswith(("draft_", "propose_", "pay_")) for c in calls):
        st.toast("Sent to your approvals. Nothing goes out until you say so.")
