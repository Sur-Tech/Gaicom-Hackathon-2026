"""Inventory: plain functions. Regular code does every count; the LLM only writes
the supplier email and reads shelf photos.

Stock moves:
    job_created           -> deduct each item's Recipe from Supply.qty_on_hand
    job cancelled         -> put it back
    reorder approved      -> the email counts as sent; the order shows as "on order"
    delivery received     -> add the ordered qty to stock
    shelf photo / recount -> set qty_on_hand to the counted number
"""

from __future__ import annotations

import json
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from sqlalchemy import select

from src.core import approvals, db, events
from src.core.llm import LLMError, ask

MODULE_NAME = "inventory"


class InventoryError(ValueError):
    """Shown to the owner as-is."""


# --- reading -------------------------------------------------------------------------

@dataclass
class StockLine:
    id: int
    name: str
    unit: str
    qty: float
    reorder_point: float
    reorder_qty: float
    unit_cost: float
    supplier_id: int | None
    supplier: str

    @property
    def low(self) -> bool:
        return self.qty <= self.reorder_point

    @property
    def value(self) -> float:
        return round(self.qty * self.unit_cost, 2)


def stock(business_id: int, only_low: bool = False) -> list[StockLine]:
    """Every supply with its supplier's name. Low ones first when only_low."""
    with db.session() as s:
        rows = s.execute(
            select(db.Supply, db.Person.name).outerjoin(db.Person, db.Supply.supplier_id == db.Person.id)
            .where(db.Supply.business_id == business_id).order_by(db.Supply.name)).all()
    lines = [StockLine(x.id, x.name, x.unit, round(x.qty_on_hand, 2), x.reorder_point, x.reorder_qty,
                       x.unit_cost, x.supplier_id, supplier or "No supplier") for x, supplier in rows]
    if only_low:
        lines = sorted((x for x in lines if x.low), key=lambda x: x.qty / x.reorder_point if x.reorder_point else 0)
    return lines


def find_supplies(business_id: int, query: str) -> list[StockLine]:
    """Case-insensitive match on any word of the query ("mozz" finds Whole-milk mozzarella)."""
    words = [w for w in re.split(r"\W+", query.lower()) if len(w) > 2]
    lines = stock(business_id)
    if not words:
        return lines
    return [x for x in lines if any(w.rstrip("s") in x.name.lower() for w in words)]


def _business(s, business_id: int) -> db.Business:
    biz = s.get(db.Business, business_id)
    if biz is None:
        raise InventoryError(f"No business {business_id}")
    return biz


def labels(business_id: int) -> dict:
    with db.session() as s:
        return dict((_business(s, business_id).config or {}).get("labels", {}))


# --- stock moves (event handlers call these) -----------------------------------------

def _apply_recipes(business_id: int, items: list[dict], sign: int) -> dict[str, float]:
    """Use up (sign=-1) or put back (sign=+1) the supplies for these items.
    Returns {supply name: new qty}. Emits supply_low when a supply drops to its reorder point."""
    qty_by_offering = defaultdict(float)
    for it in items:
        qty_by_offering[int(it["offering_id"])] += float(it.get("qty", 1))
    if not qty_by_offering:
        return {}
    crossed, changed = [], {}
    with db.session() as s:
        recipes = s.scalars(select(db.Recipe).where(
            (db.Recipe.business_id == business_id) & db.Recipe.offering_id.in_(list(qty_by_offering)))).all()
        use = defaultdict(float)
        for r in recipes:
            use[r.supply_id] += r.qty * qty_by_offering[r.offering_id]
        for supply in s.scalars(select(db.Supply).where(db.Supply.id.in_(list(use)))):
            was_low = supply.qty_on_hand <= supply.reorder_point
            supply.qty_on_hand = max(0.0, round(supply.qty_on_hand + sign * use[supply.id], 3))
            changed[supply.name] = supply.qty_on_hand
            if sign < 0 and not was_low and supply.qty_on_hand <= supply.reorder_point:
                crossed.append({"supply_id": supply.id, "name": supply.name, "qty": supply.qty_on_hand,
                                "unit": supply.unit, "reorder_point": supply.reorder_point})
    for c in crossed:
        events.emit("supply_low", business_id=business_id, **c)
    return changed


def deduct_for_items(business_id: int, items: list[dict]) -> dict[str, float]:
    return _apply_recipes(business_id, items, -1)


def restore_for_job(business_id: int, job_id: int) -> dict[str, float]:
    with db.session() as s:
        items = [{"offering_id": i.offering_id, "qty": i.qty}
                 for i in s.scalars(select(db.JobItem).where(db.JobItem.job_id == job_id))]
    return _apply_recipes(business_id, items, +1)


def set_counts(business_id: int, counts: dict[int, float], source: str = "recount") -> list[dict]:
    """Owner-confirmed counts {supply_id: qty}. Returns what changed."""
    changes = []
    with db.session() as s:
        for supply in s.scalars(select(db.Supply).where(
                (db.Supply.business_id == business_id) & db.Supply.id.in_(list(counts)))):
            new = max(0.0, float(counts[supply.id]))
            if abs(new - supply.qty_on_hand) > 1e-9:
                changes.append({"supply_id": supply.id, "name": supply.name, "old": supply.qty_on_hand, "new": new})
                supply.qty_on_hand = new
    if changes:
        events.emit("stock_counted", business_id=business_id, source=source, changes=changes)
    return changes


# --- reorders ------------------------------------------------------------------------

@dataclass
class ReorderDraft:
    supplier_id: int | None
    supplier: str
    email_to: str | None
    lines: list[dict]          # {supply_id, name, qty, unit, unit_cost, cost}
    email: str = ""
    ai_written: bool = False

    @property
    def total(self) -> float:
        return round(sum(x["cost"] for x in self.lines), 2)

    @property
    def subject(self) -> str:
        return f"Order request: {', '.join(x['name'] for x in self.lines[:3])}" + \
            (f" + {len(self.lines) - 3} more" if len(self.lines) > 3 else "")


def qty_text(qty: float, unit: str) -> str:
    """60 lb / 3 bunch / 200 (for "each")."""
    return f"{qty:g}" if unit in ("each", "ea", "") else f"{qty:g} {unit}"


def already_ordered(business_id: int) -> set[int]:
    """Supplies in a reorder that is waiting for approval or approved but not yet received."""
    open_reorders = [a for a in approvals.list_approvals(business_id, status="pending")
                     if a.module == MODULE_NAME and a.action_type == "reorder"] + on_order(business_id)
    return {int(x["supply_id"]) for a in open_reorders for x in _reorder_lines(a.payload or {})}


def reorder_groups(business_id: int, supply_ids: list[int] | None = None) -> list[ReorderDraft]:
    """Low supplies (or the given ones) grouped by supplier, each at its usual reorder qty.
    With no supply_ids, skips anything already waiting for approval or on order."""
    lines = stock(business_id, only_low=supply_ids is None)
    if supply_ids is not None:
        wanted = set(supply_ids)
        lines = [x for x in lines if x.id in wanted]
    else:
        skip = already_ordered(business_id)
        lines = [x for x in lines if x.id not in skip]
    groups: dict[int | None, list[StockLine]] = defaultdict(list)
    for x in lines:
        groups[x.supplier_id].append(x)
    with db.session() as s:
        emails = {p.id: p.email for p in s.scalars(select(db.Person).where(db.Person.id.in_(
            [k for k in groups if k is not None])))}
    drafts = []
    for supplier_id, items in groups.items():
        drafts.append(ReorderDraft(
            supplier_id=supplier_id, supplier=items[0].supplier, email_to=emails.get(supplier_id),
            lines=[{"supply_id": x.id, "name": x.name, "qty": x.reorder_qty or max(1.0, x.reorder_point * 2),
                    "unit": x.unit, "unit_cost": x.unit_cost,
                    "cost": round((x.reorder_qty or max(1.0, x.reorder_point * 2)) * x.unit_cost, 2)}
                   for x in items]))
    return sorted(drafts, key=lambda d: -d.total)


def _order_lines_text(draft: ReorderDraft) -> str:
    return "\n".join(f"- {qty_text(x['qty'], x['unit'])} {x['name']}" for x in draft.lines)


def template_email(draft: ReorderDraft, business_name: str, owner: str) -> str:
    """Plain fallback used when the AI is unavailable."""
    return (f"Hi {draft.supplier} team,\n\nWe'd like to place an order for our next delivery:\n\n"
            f"{_order_lines_text(draft)}\n\nPlease confirm the delivery day and total. Thank you!\n\n"
            f"{owner or 'The team'}\n{business_name}")


def write_email(business_id: int, draft: ReorderDraft) -> ReorderDraft:
    """Have the AI write the supplier email (falls back to a template if the AI is off)."""
    with db.session() as s:
        biz = _business(s, business_id)
        name, cfg = biz.name, biz.config or {}
    owner = cfg.get("owner_name", "")
    prompt = (
        f"Write a short, friendly email from {owner or 'the owner'} at {name} "
        f"({cfg.get('town', 'a local business')}) to our supplier {draft.supplier}, placing this order:\n"
        f"{_order_lines_text(draft)}\n\n"
        "Ask them to confirm the delivery day and total. Keep the quantities exactly as listed. "
        "No subject line, no placeholders in brackets, plain text only, under 120 words. "
        "Sign it with the owner's name and the business name.")
    try:
        draft.email, draft.ai_written = ask(prompt), True
    except LLMError:
        draft.email, draft.ai_written = template_email(draft, name, owner), False
    return draft


def propose_reorder(business_id: int, draft: ReorderDraft) -> db.Approval:
    """Send a drafted reorder to the approvals inbox. Nothing is ordered until it's approved."""
    if not draft.lines:
        raise InventoryError("Nothing to order.")
    items = ", ".join(f"{qty_text(x['qty'], x['unit'])} {x['name'].lower()}" for x in draft.lines[:3])
    more = f" + {len(draft.lines) - 3} more" if len(draft.lines) > 3 else ""
    return approvals.propose(
        business_id, module=MODULE_NAME, action_type="reorder",
        summary=f"Reorder {items}{more} from {draft.supplier}",
        payload={"supplier_id": draft.supplier_id, "supplier": draft.supplier, "email_to": draft.email_to,
                 "subject": draft.subject, "message": draft.email, "lines": draft.lines},
        amount=draft.total)


def draft_and_propose(business_id: int, supply_ids: list[int] | None = None) -> list[db.Approval]:
    """Group low (or given) supplies by supplier, write each email, and propose each order."""
    return [propose_reorder(business_id, write_email(business_id, d))
            for d in reorder_groups(business_id, supply_ids)]


def _reorder_lines(payload: dict) -> list[dict]:
    """Approval payload -> order lines (also reads the short {supply_id, qty} form)."""
    if payload.get("lines"):
        return payload["lines"]
    if payload.get("supply_id"):
        return [{"supply_id": payload["supply_id"], "qty": payload.get("qty", 0)}]
    return []


def mark_sent(approval_id: int, business_id: int | None = None) -> None:
    """An approved reorder: the email counts as sent (a real app would email it here)."""
    with db.session() as s:
        a = s.get(db.Approval, approval_id)
        if a is None or (business_id is not None and a.business_id != business_id):
            raise InventoryError(f"No reorder #{approval_id}")
        a.payload = {**(a.payload or {}), "sent_at": datetime.now().isoformat(timespec="minutes")}
    approvals.mark_done(approval_id)


def on_order(business_id: int) -> list[db.Approval]:
    """Reorders that were approved and sent but haven't been received yet."""
    rows = approvals.list_approvals(business_id, status="done")
    return [a for a in rows if a.module == MODULE_NAME and a.action_type == "reorder"
            and not (a.payload or {}).get("received_at")]


def receive(business_id: int, approval_id: int) -> dict[str, float]:
    """The delivery arrived: add each ordered qty to stock."""
    with db.session() as s:
        a = s.get(db.Approval, approval_id)
        if a is None or a.business_id != business_id or a.module != MODULE_NAME:
            raise InventoryError(f"No reorder #{approval_id}")
        if (a.payload or {}).get("received_at"):
            raise InventoryError("Already received.")
        added = {}
        for line in _reorder_lines(a.payload or {}):
            supply = s.get(db.Supply, int(line["supply_id"]))
            if supply is not None and supply.business_id == business_id:
                supply.qty_on_hand = round(supply.qty_on_hand + float(line["qty"]), 3)
                added[supply.name] = supply.qty_on_hand
        a.payload = {**(a.payload or {}), "received_at": datetime.now().isoformat(timespec="minutes")}
    events.emit("delivery_received", business_id=business_id, approval_id=approval_id, added=added)
    return added


# --- sold out ("86") -----------------------------------------------------------------

def sold_out(business_id: int) -> set[int]:
    with db.session() as s:
        return set((_business(s, business_id).config or {}).get("out_of_stock", []))


def set_sold_out(business_id: int, offering_id: int, out: bool = True) -> None:
    """Mark an offering unavailable (stored in Business.config, read by the orders form)."""
    with db.session() as s:
        biz = _business(s, business_id)
        current = set((biz.config or {}).get("out_of_stock", []))
        current = current | {offering_id} if out else current - {offering_id}
        biz.config = {**(biz.config or {}), "out_of_stock": sorted(current)}   # new dict so it saves
    events.emit("offering_availability_changed", business_id=business_id, offering_id=offering_id, sold_out=out)


def cannot_make(business_id: int) -> dict[int, list[str]]:
    """Offerings whose recipe needs a supply that has run out: {offering_id: [missing supply names]}."""
    with db.session() as s:
        rows = s.execute(select(db.Recipe.offering_id, db.Supply.name, db.Supply.qty_on_hand, db.Recipe.qty)
                         .join(db.Supply, db.Recipe.supply_id == db.Supply.id)
                         .where(db.Recipe.business_id == business_id)).all()
    out = defaultdict(list)
    for offering_id, name, on_hand, need in rows:
        if on_hand < need:
            out[offering_id].append(name)
    return dict(out)


def offerings(business_id: int) -> list[db.Offering]:
    with db.session() as s:
        return list(s.scalars(select(db.Offering).where(db.Offering.business_id == business_id)
                              .order_by(db.Offering.category, db.Offering.name)))


# --- snap the shelf ------------------------------------------------------------------

def _json_from(text: str):
    """Pull the first JSON object/array out of an AI answer (it may add ```json fences)."""
    m = re.search(r"(\{.*\}|\[.*\])", text, re.DOTALL)
    if not m:
        raise LLMError("The AI didn't return a readable answer. Try again.")
    return json.loads(m.group(1))


def count_from_photo(business_id: int, image: str | Path) -> list[dict]:
    """Ask the AI to count what it sees, matched to existing supply names.
    Returns [{supply_id, name, unit, current, counted, note}] for the owner to check."""
    lines = stock(business_id)
    catalog = "\n".join(f"- {x.name} (counted in {x.unit})" for x in lines)
    answer = ask(
        "This is a photo of a storage shelf / walk-in. Count the items you can clearly see and match each "
        f"one to exactly one name from this list:\n{catalog}\n\n"
        "Count in the unit given (each = individual items; lb = estimate pounds from package sizes on labels; "
        "otherwise count packages). Skip anything not on the list or not clearly visible. "
        'Answer with JSON only: {"items": [{"name": "<exact name from the list>", "count": <number>, '
        '"note": "<what you saw, under 10 words>"}]}',
        images=[image])
    by_name = {x.name.lower(): x for x in lines}
    out = []
    for item in _json_from(answer).get("items", []):
        x = by_name.get(str(item.get("name", "")).lower())
        if x is None:
            continue
        out.append({"supply_id": x.id, "name": x.name, "unit": x.unit, "current": x.qty,
                    "counted": float(item.get("count", 0) or 0), "note": str(item.get("note", ""))[:80]})
    return out
