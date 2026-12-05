"""Shared look and wording, so every page reads as one product.

Use these instead of hand-written HTML. Black and white only: status is shown with weight,
fill and shape (see src/assets/style.css). Formats used everywhere:
    money(1240.5)      -> "$1,240.50"
    day(d)             -> "Fri, Dec 4"
    clock(t)           -> "7:45 PM"
    relative_day(d)    -> "today" / "tomorrow" / "in 3 days" / "2 days late" / "Fri, Dec 18"
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime
from html import escape
from pathlib import Path

import streamlit as st

ASSETS = Path(__file__).parent / "assets"


# --- formats -------------------------------------------------------------------------

def money(x: float | None) -> str:
    return "–" if x is None else f"${x:,.2f}"


def money_round(x: float) -> str:
    """For limits and round amounts in a sentence: $50 rather than $50.00."""
    return f"${x:,.0f}" if float(x).is_integer() else money(x)


def plural(n: int, word: str, many: str | None = None) -> str:
    return f"{n} {word if n == 1 else (many or word + 's')}"


def day(d: date) -> str:
    return f"{d:%a, %b} {d.day}"


def clock(t: datetime) -> str:
    return t.strftime("%I:%M %p").lstrip("0")


def relative_day(d: date | None) -> str:
    if d is None:
        return "no date"
    days = (d - date.today()).days
    if days < -1:
        return f"{-days} days late"
    if days == -1:
        return "1 day late"
    return {0: "today", 1: "tomorrow"}.get(days, f"in {days} days" if days < 7 else day(d))


def ago(t: datetime) -> str:
    mins = int((datetime.now() - t).total_seconds() // 60)
    if mins < 1:
        return "just now"
    if mins < 60:
        return f"{mins} min ago"
    if mins < 60 * 24:
        return f"{mins // 60} hr ago"
    return day(t.date())


def greeting(now: datetime | None = None) -> str:
    """'Good evening. Here's tonight.'"""
    h = (now or datetime.now()).hour
    if h < 12:
        return "Good morning. Here’s today."
    if h < 17:
        return "Good afternoon. Here’s the rest of today."
    return "Good evening. Here’s tonight."


def lower_first(name: str) -> str:
    """'Green peppers' -> 'green peppers' (but keep 'BBQ sauce')."""
    return name[0].lower() + name[1:] if name[:1].isupper() and not name[:2].isupper() else name


def join_names(names: list[str], limit: int = 3) -> str:
    names = [lower_first(n) for n in names]
    if len(names) > limit:
        return ", ".join(names[:limit]) + f" and {len(names) - limit} more"
    return names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]


def sentence(text: str) -> str:
    return text[:1].upper() + text[1:]


# --- building blocks -------------------------------------------------------------------

def css() -> None:
    """Load the stylesheet. app.py calls this once per run; every page inherits it."""
    st.html(f"<style>{(ASSETS / 'style.css').read_text(encoding='utf-8')}</style>")


def _md(html: str) -> None:
    st.markdown(html, unsafe_allow_html=True)


def page_header(title: str, subtitle: str | None = None) -> None:
    _md(f'<div class="ba-header"><div class="ba-title">{escape(title)}</div>'
        + (f'<p class="ba-subtitle">{escape(subtitle)}</p>' if subtitle else "") + "</div>")


def section(title: str, hint: str | None = None) -> None:
    _md(f'<div class="ba-section">{escape(title)}</div>'
        + (f'<div class="ba-hint">{escape(hint)}</div>' if hint else '<div class="ba-hint tight"></div>'))


@dataclass
class Metric:
    label: str
    value: str
    context: str = ""
    urgent: bool = False   # bold context with a black dot


def metrics(items: list[Metric]) -> None:
    def one(m: Metric) -> str:
        context = (f'<div class="ba-metric-context">{urgent(m.context) if m.urgent else escape(m.context)}</div>'
                   if m.context else "")
        return (f'<div class="ba-metric{" urgent" if m.urgent else ""}">'
                f'<div class="ba-metric-label">{escape(m.label)}</div>'
                f'<div class="ba-metric-value" title="{escape(m.value)}">{escape(m.value)}</div>{context}</div>')
    _md(f'<div class="ba-metrics">{"".join(one(m) for m in items)}</div>')


def pill(text: str, kind: str = "") -> str:
    """kind: outline (new) | grey (in progress) | black (ready) | '' (quiet tag)."""
    return f'<span class="ba-pill {kind}">{escape(text)}</span>'


def status_pill(status: str) -> str:
    """Job status: New = outline, Cooking = grey, Ready = black, Done = struck through."""
    if status in ("done", "cancelled"):
        return f'<span class="ba-done">{"Done" if status == "done" else "Cancelled"}</span>'
    text, kind = {"new": ("New", "outline"), "in_progress": ("Cooking", "grey"),
                  "ready": ("Ready", "black")}.get(status, (sentence(status.replace("_", " ")), ""))
    return pill(text, kind)


def urgent(text: str) -> str:
    return f'<span class="ba-urgent">{escape(text)}</span>'


def empty_state(title: str, next_step: str) -> None:
    """One calm sentence, then what to do next."""
    _md(f'<div class="ba-empty"><b>{escape(title)}</b>{escape(next_step)}</div>')


def row(title: str, detail_html: str = "", right_html: str = "") -> str:
    """One list row: a title, a muted detail line (may hold pills), something on the right."""
    return (f'<div class="ba-row"><div class="ba-row-main"><div class="ba-row-title">{escape(title)}</div>'
            + (f'<div class="ba-row-detail">{detail_html}</div>' if detail_html else "")
            + f'</div><div class="ba-row-right">{right_html}</div></div>')


def rows(items: list[str]) -> None:
    _md(f'<div class="ba-rows">{"".join(items)}</div>')


def item(title: str, meta_html: str = "") -> None:
    """Title + meta line inside a boxed item (approval, saved automation)."""
    _md(f'<div class="ba-item-title">{escape(title)}</div>'
        + (f'<div class="ba-item-meta">{meta_html}</div>' if meta_html else ""))


def flash(key: str) -> None:
    """Show a short confirmation that was saved before a rerun."""
    if msg := st.session_state.pop(key, None):
        st.toast(msg)


def gap(px: int = 24) -> None:
    _md(f'<div style="height:{px}px"></div>')
