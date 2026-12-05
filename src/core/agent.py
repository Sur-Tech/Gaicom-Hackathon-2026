"""Chat agent: the owner asks questions in plain English; the AI answers using
the tools of every module the business has switched on.

    from src.core import agent
    reply = agent.chat(business_id, "what sold most this week?", history=[...])
    reply.text        # the answer
    reply.tool_calls  # which tools it used, with their inputs and results

Rules the agent follows (and the code enforces where it can):
- Numbers come from tools, never from the model's memory.
- business_id is filled in by the code, so the AI can't look at another business.
- Tools that spend money only create approval requests (approvals.propose).
"""

from __future__ import annotations

import inspect
import json
import time
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any, Callable

from src.core import db, registry
from src.core.llm import ask

AGENT_MODEL = "fast"   # "smart" for harder questions; "fast" keeps chat snappy
MAX_HISTORY_TURNS = 10


@dataclass
class ToolCall:
    name: str
    args: dict[str, Any]
    result: str
    seconds: float


@dataclass
class Reply:
    text: str
    tool_calls: list[ToolCall] = field(default_factory=list)


def _bind(tool: Callable, business_id: int, log: list[ToolCall]) -> Callable:
    """Wrap a module tool: hide its business_id parameter (we fill it in) and record each call."""
    sig = inspect.signature(tool)
    takes_bid = "business_id" in sig.parameters

    def wrapper(**kwargs):
        start = time.perf_counter()
        try:
            result = tool(business_id, **kwargs) if takes_bid else tool(**kwargs)
        except Exception as e:  # the AI sees the error and can try something else
            result = json.dumps({"error": str(e)})
        result = result if isinstance(result, str) else json.dumps(result, default=str)
        log.append(ToolCall(tool.__name__, kwargs, result, round(time.perf_counter() - start, 2)))
        return result

    wrapper.__name__ = tool.__name__
    wrapper.__doc__ = tool.__doc__
    wrapper.__signature__ = sig.replace(parameters=[p for n, p in sig.parameters.items() if n != "business_id"])
    wrapper.__annotations__ = {k: v for k, v in getattr(tool, "__annotations__", {}).items() if k != "business_id"}
    return wrapper


def tools(business_id: int, log: list[ToolCall] | None = None) -> list[Callable]:
    """Every AI-callable tool from the business's enabled modules, bound to this business."""
    log = log if log is not None else []
    return [_bind(t, business_id, log) for t in registry.tools_for(business_id)]


def _system(business: db.Business) -> str:
    cfg = business.config or {}
    labels = cfg.get("labels", {})
    now = datetime.now()
    words = ", ".join(f"{k} = {v}" for k, v in labels.items())
    limit = cfg.get("rules", {}).get("auto_approve_limit")
    return (
        f"You are BizAgent, the assistant for {business.name}"
        f"{', a ' + business.type.replace('_', ' ') if business.type else ''}"
        f"{' in ' + cfg['town'] if cfg.get('town') else ''}. You talk with the owner"
        f"{' ' + cfg['owner_name'] if cfg.get('owner_name') else ''}.\n"
        f"Right now it is {now:%A %B} {now.day}, {now:%Y} at {now:%H:%M}.\n"
        f"This business's words: {words or 'standard'}. Use them.\n\n"
        "Rules:\n"
        "- Every number, name, count, price or date you state must come from a tool result in this "
        "conversation. If no tool gives it, say you don't have that data. Never estimate or guess.\n"
        "- Call tools whenever the question needs data, even if you think you know the answer.\n"
        "- You cannot spend money, order or pay directly. Tools that order or pay only create requests in "
        "the owner's approvals inbox; say so plainly when you use one"
        f"{f' (requests up to ${limit:g} are approved automatically)' if limit else ''}.\n"
        "- Be brief and warm: short paragraphs or a few bullets, plain words, no jargon. "
        "Format money like $1,234.50."
    )


def _transcript(history: list[dict[str, str]]) -> str:
    turns = history[-MAX_HISTORY_TURNS * 2:]
    return "\n\n".join(f"{'Owner' if m['role'] == 'user' else 'You'}: {m['content']}" for m in turns)


def chat(business_id: int, message: str, history: list[dict[str, str]] | None = None) -> Reply:
    """Answer one owner message. history = earlier [{"role": "user"|"assistant", "content": ...}]."""
    with db.session() as s:
        business = s.get(db.Business, business_id)
        if business is None:
            raise ValueError(f"No business {business_id}")
    log: list[ToolCall] = []
    prompt = message
    if history:
        prompt = (f"Conversation so far:\n{_transcript(history)}\n\n"
                  f"Owner's new message: {message}\n\n"
                  "Answer the new message. Re-check numbers with tools; earlier answers may be out of date.")
    text = ask(prompt, tools=tools(business_id, log), model=AGENT_MODEL, system=_system(business))
    return Reply(text=text, tool_calls=log)
