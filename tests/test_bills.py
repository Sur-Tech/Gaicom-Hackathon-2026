"""Bills: invoice reading (fake AI), saving, paying through approvals, tools."""

import json
from datetime import date, timedelta

import pytest

from src.core import approvals
from src.modules.bills import MODULE, logic
from src.modules.bills.tools import list_bills, propose_bill_payment

ANSWER = ('Here you go:\n```json\n{"vendor": "Hudson Valley Dairy Co.", "amount": "$292.95", '
          '"due_date": "2026-12-17", "invoice_date": "2026-12-03", "invoice_number": "HVD-20417", '
          '"category": "Food", "note": "Dairy delivery"}\n```')


def test_contract():
    from src.core import registry
    registry.validate(MODULE)


def test_extract_invoice_parses_ai_json(shop, monkeypatch, tmp_path):
    seen = {}
    def fake(prompt, images=None, **kw):
        seen["images"] = images
        return ANSWER
    monkeypatch.setattr(logic, "ask", fake)
    f = tmp_path / "inv.png"
    f.write_bytes(b"x")
    e = logic.extract_invoice(shop, f)
    assert (e.vendor, e.amount, e.due_date, e.category) == ("Hudson Valley Dairy Co.", 292.95, date(2026, 12, 17), "food")
    assert e.invoice_number == "HVD-20417" and seen["images"] == [f]


def test_bad_ai_answer_is_a_friendly_error(shop, monkeypatch, tmp_path):
    monkeypatch.setattr(logic, "ask", lambda *a, **k: "I can't read this")
    with pytest.raises(logic.LLMError):
        logic.extract_invoice(shop, tmp_path / "x.png")


def test_save_bill_and_duplicates(shop):
    due = date.today() + timedelta(days=10)
    bill_id = logic.save_bill(shop, "Hudson Valley Dairy Co.", 292.95, due, "food")
    assert bill_id in [b.id for b in logic.bills(shop)]
    with pytest.raises(logic.BillError, match="already saved"):
        logic.save_bill(shop, "Hudson Valley Dairy Co.", 292.95, due, "food")
    with pytest.raises(logic.BillError):
        logic.save_bill(shop, "", 10, due)
    with pytest.raises(logic.BillError):
        logic.save_bill(shop, "X", 0, due)


def test_known_vendor_matching(shop):
    assert logic.known_vendor(shop, "Jakes Restaurant Supply") == "Jake's Restaurant Supply"
    assert logic.known_vendor(shop, "Garden State Fresh Produce") == "Garden State Fresh Produce"
    assert logic.known_vendor(shop, "Unknown Co") is None


def test_pay_goes_through_approvals(shop):
    bill = next(b for b in logic.bills(shop) if b.vendor.startswith("Electric"))
    a = logic.propose_payment(shop, bill.id)
    assert a.status == "pending" and a.payload["amount"] == 412.17
    with pytest.raises(logic.BillError, match="already waiting"):
        logic.propose_payment(shop, bill.id)
    assert bill.id in [b.id for b in logic.bills(shop)]          # still unpaid
    approvals.approve(a.id)
    assert approvals.get(a.id).status == "done"
    assert bill.id not in [b.id for b in logic.bills(shop)]
    assert bill.id in [b.id for b in logic.bills(shop, "paid")]


def test_small_bill_auto_approved_and_paid(shop):
    bill_id = logic.save_bill(shop, "Coffee Guy", 18.0, date.today() + timedelta(days=3))
    assert logic.propose_payment(shop, bill_id).status == "done"
    assert bill_id in [b.id for b in logic.bills(shop, "paid")]


def test_seeded_pay_approval_marks_bill_paid(shop):
    a = next(x for x in approvals.list_approvals(shop) if x.module == "bills")
    approvals.approve(a.id)
    assert "Garden State Fresh Produce" in [b.vendor for b in logic.bills(shop, "paid")]


def test_list_bills_tool(shop):
    data = json.loads(list_bills(shop))
    assert data["count"] == 3 and data["total"] == pytest.approx(642.80 + 186.45 + 412.17)
    assert data["bills"][0]["vendor"] == "Garden State Fresh Produce"          # due soonest


def test_propose_bill_payment_tool(shop):
    out = json.loads(propose_bill_payment(shop, "electric"))
    assert out["created"] and out["status"] == "pending"
    assert not json.loads(propose_bill_payment(shop, "electric"))["created"]  # already waiting
    assert not json.loads(propose_bill_payment(shop, "nobody"))["created"]
