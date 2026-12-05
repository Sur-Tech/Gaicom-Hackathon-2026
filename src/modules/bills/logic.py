"""Bills: plain functions. The LLM only reads the invoice; code does dates, totals and checks.

Flow: upload invoice -> extract_invoice() (AI) -> owner checks the fields -> save_bill()
      -> "Pay" -> propose_payment() -> owner approves -> handler marks it paid.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

from sqlalchemy import select

from src.core import approvals, db, events
from src.core.llm import LLMError, ask

MODULE_NAME = "bills"
CATEGORIES = ["supplies", "food", "produce", "packaging", "utilities", "rent", "payroll",
              "insurance", "equipment", "repairs", "services", "taxes & fees", "other"]


class BillError(ValueError):
    """Shown to the owner as-is."""


@dataclass
class Extracted:
    vendor: str
    amount: float | None
    due_date: date | None
    category: str
    invoice_number: str = ""
    invoice_date: date | None = None
    note: str = ""


def _parse_date(value) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _parse_amount(value) -> float | None:
    if value is None or value == "":
        return None
    try:
        return round(float(str(value).replace("$", "").replace(",", "").strip()), 2)
    except ValueError:
        return None


def _json_from(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.DOTALL)
    if not m:
        raise LLMError("The AI couldn't read that invoice. Try a clearer photo, or type it in.")
    return json.loads(m.group(0))


def extract_invoice(business_id: int, file: str | Path, today: date | None = None) -> Extracted:
    """Read an invoice image/PDF with the AI. The owner checks the result before it's saved."""
    today = today or date.today()
    answer = ask(
        "Read this supplier invoice/bill. Answer with JSON only, no other text:\n"
        '{"vendor": "<company that is billing us>", "amount": <total amount due as a number>, '
        '"due_date": "<YYYY-MM-DD or null>", "invoice_date": "<YYYY-MM-DD or null>", '
        '"invoice_number": "<string or empty>", '
        f'"category": "<one of: {", ".join(CATEGORIES)}>", "note": "<what it is for, under 12 words>"}}\n'
        f"Today is {today.isoformat()}. If there's no due date but there are payment terms like 'Net 14', "
        "work it out from the invoice date. Use the TOTAL DUE, not a subtotal. Use null when unsure.",
        images=[file])
    data = _json_from(answer)
    category = str(data.get("category") or "other").lower()
    inv_date = _parse_date(data.get("invoice_date"))
    return Extracted(
        vendor=str(data.get("vendor") or "").strip(),
        amount=_parse_amount(data.get("amount")),
        due_date=_parse_date(data.get("due_date")),
        category=category if category in CATEGORIES else "other",
        invoice_number=str(data.get("invoice_number") or "").strip(),
        invoice_date=inv_date,
        note=str(data.get("note") or "")[:120])


def known_vendor(business_id: int, name: str) -> str | None:
    """If the name matches a supplier we know (loosely), return the stored spelling."""
    key = re.sub(r"[^a-z0-9]", "", name.lower())
    if not key:
        return None
    with db.session() as s:
        for n in s.scalars(select(db.Person.name).where(
                (db.Person.business_id == business_id) & (db.Person.role == "supplier"))):
            k = re.sub(r"[^a-z0-9]", "", n.lower())
            if k and (k in key or key in k):
                return n
    return None


def find_duplicate(business_id: int, vendor: str, amount: float, due_date: date | None) -> db.Money | None:
    with db.session() as s:
        return s.scalar(select(db.Money).where(
            (db.Money.business_id == business_id) & (db.Money.direction == "out")
            & (db.Money.vendor == vendor) & (db.Money.amount == round(amount, 2))
            & (db.Money.due_date == due_date)))


def save_bill(business_id: int, vendor: str, amount: float, due_date: date | None,
              category: str = "other", source_file: str | None = None) -> int:
    """Record an unpaid bill (money out). Returns its id. Emits bill_added."""
    vendor = (vendor or "").strip()
    if not vendor:
        raise BillError("Who is the bill from?")
    if amount is None or amount <= 0:
        raise BillError("The amount must be more than $0.")
    if find_duplicate(business_id, vendor, amount, due_date):
        raise BillError(f"That bill is already saved ({vendor}, ${amount:,.2f}).")
    with db.session() as s:
        m = db.Money(business_id=business_id, direction="out", amount=round(amount, 2), due_date=due_date,
                     status="unpaid", category=category, vendor=vendor, source_file=source_file)
        s.add(m)
        s.flush()
        money_id = m.id
    events.emit("bill_added", business_id=business_id, money_id=money_id, vendor=vendor, amount=round(amount, 2),
                due_date=due_date.isoformat() if due_date else None, category=category)
    return money_id


def bills(business_id: int, status: str | None = "unpaid") -> list[db.Money]:
    """Bills (money out), soonest due first; bills with no due date go last."""
    with db.session() as s:
        q = select(db.Money).where((db.Money.business_id == business_id) & (db.Money.direction == "out"))
        if status:
            q = q.where(db.Money.status == status)
        rows = list(s.scalars(q))
    return sorted(rows, key=lambda m: (m.due_date is None, m.due_date or date.max, m.id))


def pending_payment_ids(business_id: int) -> set[int]:
    """Bills that already have a payment request waiting for the owner."""
    return {int((a.payload or {}).get("money_id", 0)) for a in approvals.list_approvals(business_id)
            if a.module == MODULE_NAME and a.action_type == "pay_bill"}


def propose_payment(business_id: int, money_id: int) -> db.Approval:
    """Ask the owner to approve paying a bill. Nothing is paid until they do."""
    with db.session() as s:
        m = s.get(db.Money, money_id)
        if m is None or m.business_id != business_id or m.direction != "out":
            raise BillError(f"No bill #{money_id}")
        if m.status == "paid":
            raise BillError(f"The {m.vendor} bill is already paid.")
        vendor, amount, due = m.vendor, m.amount, m.due_date
    if money_id in pending_payment_ids(business_id):
        raise BillError(f"Paying {vendor} is already waiting for your OK.")
    due_txt = f", due {due:%b} {due.day}" if due else ""
    return approvals.propose(
        business_id, module=MODULE_NAME, action_type="pay_bill",
        summary=f"Pay {vendor} ${amount:,.2f}{due_txt}",
        payload={"money_id": money_id, "vendor": vendor, "due_date": due.isoformat() if due else None},
        amount=amount)


def mark_paid(business_id: int, money_id: int) -> None:
    with db.session() as s:
        m = s.get(db.Money, money_id)
        if m is None or m.business_id != business_id:
            raise BillError(f"No bill #{money_id}")
        m.status = "paid"
    events.emit("bill_paid", business_id=business_id, money_id=money_id)


def summary(business_id: int, today: date | None = None) -> dict:
    today = today or date.today()
    unpaid = bills(business_id)
    paid = bills(business_id, status="paid")
    return {
        "unpaid_total": round(sum(m.amount for m in unpaid), 2),
        "unpaid_count": len(unpaid),
        "due_7_days": round(sum(m.amount for m in unpaid if m.due_date and m.due_date <= today + timedelta(days=7)), 2),
        "overdue": [m for m in unpaid if m.due_date and m.due_date < today],
        "paid_total": round(sum(m.amount for m in paid), 2),
    }


def save_upload(name: str, data: bytes) -> Path:
    folder = Path(db.ROOT) / "data" / "uploads"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"invoice_{datetime.now():%Y%m%d_%H%M%S}_{Path(name).name}"
    path.write_bytes(data)
    return path
