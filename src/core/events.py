"""Tiny event bus: the only way modules talk to each other (AGENTS.md rule 2).

    from src.core import events

    @events.on("job_created")
    def deduct_stock(data: dict) -> None:
        ...

    events.emit("job_created", business_id=1, job_id=42)

Every emit is written to the EventLog table. Handlers receive one dict with
everything passed to emit(). A handler that crashes is logged and skipped, so
one broken module can't take down the others.
"""

from __future__ import annotations

import logging
from collections import defaultdict
from typing import Any, Callable

from src.core import db

log = logging.getLogger(__name__)

Handler = Callable[[dict[str, Any]], Any]
_handlers: dict[str, list[Handler]] = defaultdict(list)


def subscribe(event: str, handler: Handler) -> None:
    """Register handler for event. Registering the same function twice is a no-op."""
    if handler not in _handlers[event]:
        _handlers[event].append(handler)


def on(event: str) -> Callable[[Handler], Handler]:
    """Decorator form of subscribe()."""
    def decorator(fn: Handler) -> Handler:
        subscribe(event, fn)
        return fn
    return decorator


def handlers_for(event: str) -> list[Handler]:
    return list(_handlers.get(event, []))


def clear() -> None:
    """Forget all handlers (used by tests)."""
    _handlers.clear()


def emit(event: str, **data: Any) -> list[Any]:
    """Log the event, then call every handler. Returns the handlers' return values.

    Pass business_id=... whenever the event belongs to a business.
    """
    with db.session() as s:
        s.add(db.EventLog(business_id=data.get("business_id"), event_type=event, payload=_jsonable(data)))

    results = []
    for handler in handlers_for(event):
        try:
            results.append(handler(dict(data)))
        except Exception:
            log.exception("Handler %s failed on event %s", getattr(handler, "__qualname__", handler), event)
    return results


def _jsonable(value: Any) -> Any:
    """Make payloads safe to store as JSON (dates and objects become strings)."""
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple, set)):
        return [_jsonable(v) for v in value]
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return str(value)
