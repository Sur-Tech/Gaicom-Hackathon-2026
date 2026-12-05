import pytest

from src.core import approvals, events


def test_propose_over_limit_is_pending(business_id):
    a = approvals.propose(business_id, "inventory", "reorder", "Order boxes", {"qty": 200}, amount=124.0)
    assert a.status == "pending"
    assert a.payload == {"qty": 200, "amount": 124.0}
    assert [x.id for x in approvals.list_approvals(business_id)] == [a.id]


def test_propose_under_limit_auto_approves(business_id):
    fired = []
    events.subscribe("approval_approved", fired.append)
    a = approvals.propose(business_id, "inventory", "reorder", "Order basil", amount=14.0)
    assert a.status == "approved"
    assert a.payload["auto_approved"] is True
    assert fired[0]["approval_id"] == a.id
    assert approvals.list_approvals(business_id) == []


def test_no_amount_never_auto_approves(business_id):
    a = approvals.propose(business_id, "bills", "send_email", "Email Jake's")
    assert a.status == "pending"


def test_approve_emits_event_with_payload(business_id):
    fired = []
    events.subscribe("approval_approved", fired.append)
    a = approvals.propose(business_id, "bills", "pay_bill", "Pay utility", {"money_id": 3}, amount=412.17)
    approvals.approve(a.id)
    assert approvals.get(a.id).status == "approved"
    assert fired == [{
        "business_id": business_id, "approval_id": a.id, "module": "bills",
        "action_type": "pay_bill", "payload": {"money_id": 3, "amount": 412.17}, "summary": "Pay utility",
    }]


def test_reject(business_id):
    fired = []
    events.subscribe("approval_rejected", fired.append)
    a = approvals.propose(business_id, "bills", "pay_bill", "Pay utility", amount=412.17)
    approvals.reject(a.id)
    assert approvals.get(a.id).status == "rejected"
    assert len(fired) == 1


def test_cannot_approve_twice_or_after_reject(business_id):
    a = approvals.propose(business_id, "bills", "pay_bill", "x", amount=100)
    approvals.approve(a.id)
    with pytest.raises(approvals.ApprovalError):
        approvals.approve(a.id)
    b = approvals.propose(business_id, "bills", "pay_bill", "y", amount=100)
    approvals.reject(b.id)
    with pytest.raises(approvals.ApprovalError):
        approvals.approve(b.id)


def test_mark_done_only_after_approval(business_id):
    a = approvals.propose(business_id, "bills", "pay_bill", "x", amount=100)
    with pytest.raises(approvals.ApprovalError):
        approvals.mark_done(a.id)
    approvals.approve(a.id)
    assert approvals.mark_done(a.id).status == "done"


def test_handler_marking_done_on_auto_approve_is_reflected(business_id):
    events.subscribe("approval_approved", lambda d: approvals.mark_done(d["approval_id"]))
    a = approvals.propose(business_id, "inventory", "reorder", "small", amount=5)
    assert a.status == "done"


def test_list_filters_by_business_and_status(business_id):
    a = approvals.propose(business_id, "m", "t", "first", amount=100)
    b = approvals.propose(business_id, "m", "t", "second", amount=200)
    approvals.reject(a.id)
    assert [x.id for x in approvals.list_approvals(business_id)] == [b.id]
    assert {x.id for x in approvals.list_approvals(business_id, status=None)} == {a.id, b.id}
    assert approvals.list_approvals(business_id + 99) == []


def test_unknown_business_or_approval(business_id):
    with pytest.raises(approvals.ApprovalError):
        approvals.propose(9999, "m", "t", "x", amount=1)
    with pytest.raises(approvals.ApprovalError):
        approvals.approve(9999)


def test_update_pending_only(business_id):
    a = approvals.propose(business_id, "test", "t", "Buy 10 boxes", payload={"qty": 10, "note": "x"}, amount=100)
    approvals.update(a.id, summary="Buy 12 boxes", payload={"qty": 12}, amount=120)
    a = approvals.get(a.id)
    assert a.summary == "Buy 12 boxes" and a.payload == {"qty": 12, "note": "x", "amount": 120.0}
    approvals.reject(a.id)
    with pytest.raises(approvals.ApprovalError):
        approvals.update(a.id, summary="nope")
