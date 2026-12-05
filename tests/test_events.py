from datetime import date

from sqlalchemy import select

from src.core import db, events


def test_emit_calls_handler_with_data():
    seen = []
    events.subscribe("job_created", lambda data: seen.append(data))
    events.emit("job_created", business_id=1, job_id=42)
    assert seen == [{"business_id": 1, "job_id": 42}]


def test_on_decorator_and_return_values():
    @events.on("ping")
    def pong(data):
        return f"pong {data['n']}"

    assert events.emit("ping", n=3) == ["pong 3"]


def test_emit_is_logged_to_event_log():
    events.emit("bill_added", business_id=7, amount=12.5, due=date(2026, 12, 5))
    with db.session() as s:
        row = s.scalars(select(db.EventLog)).one()
    assert row.event_type == "bill_added"
    assert row.business_id == 7
    assert row.payload == {"business_id": 7, "amount": 12.5, "due": "2026-12-05"}


def test_event_without_handlers_still_logged():
    assert events.emit("nobody_listens") == []
    with db.session() as s:
        assert s.scalars(select(db.EventLog.event_type)).all() == ["nobody_listens"]


def test_same_handler_registered_once():
    calls = []
    handler = lambda data: calls.append(1)  # noqa: E731
    events.subscribe("x", handler)
    events.subscribe("x", handler)
    events.emit("x")
    assert calls == [1]


def test_broken_handler_does_not_stop_others():
    def broken(data):
        raise RuntimeError("boom")

    events.subscribe("x", broken)
    events.subscribe("x", lambda data: "ok")
    assert events.emit("x") == ["ok"]


def test_handler_cannot_mutate_data_for_others():
    events.subscribe("x", lambda data: data.update(hacked=True))
    seen = []
    events.subscribe("x", lambda data: seen.append(data))
    events.emit("x", a=1)
    assert seen == [{"a": 1}]
