"""The ONE place the app talks to an LLM (AGENTS.md hard rule 4).

Usage:
    from src.core.llm import ask
    ask("Summarize this invoice: ...")                  # fast + cheap
    ask("Plan next week's staffing", model="smart")     # best quality
    ask("How many boxes are left?", tools=[check_stock]) # AI may call your functions
    ask("Count the boxes on this shelf", images=["shelf.jpg"])

Regular code does math and rules; call ask() only for messy language work.
"""

from __future__ import annotations

import base64
import mimetypes
import os
from pathlib import Path
from typing import Callable, Literal

import anthropic
from anthropic import beta_tool
from dotenv import load_dotenv

load_dotenv()

# "fast" = cheap/quick work (reading invoices, short drafts).
# "smart" = harder reasoning (onboarding interview, turning English into rules).
MODELS = {
    "fast": os.getenv("LLM_FAST_MODEL", "claude-haiku-5-5"),
    "smart": os.getenv("LLM_SMART_MODEL", "claude-opus-5-5"),
}

# Opus 5.5 can decline some requests for safety reasons; this beta lets the API
# retry the same request on a fallback model automatically. Haiku has no
# server-side fallback, so it is only sent for the smart tier.
_FALLBACK_BETA = "server-side-fallback-2026-07-01"

DEFAULT_SYSTEM = (
    "You are the assistant inside a management app for a small local business. "
    "Be concise and practical. Never invent numbers: use the tools or the data "
    "you are given."
)

_client: anthropic.Anthropic | None = None


class LLMError(RuntimeError):
    """Raised when the LLM call fails, with a message safe to show the owner."""


def _get_client() -> anthropic.Anthropic:
    global _client
    if _client is None:
        if not os.getenv("ANTHROPIC_API_KEY"):
            raise LLMError(
                "No ANTHROPIC_API_KEY found. Copy .env.example to .env and paste your key."
            )
        _client = anthropic.Anthropic()
    return _client


def _image_block(image: str | Path | bytes) -> dict:
    """Turn a file path (or raw bytes, assumed JPEG) into an image content block.
    A .pdf path becomes a document block, so invoices can be PDFs too."""
    if isinstance(image, bytes):
        data, media_type = image, "image/jpeg"
    else:
        path = Path(image)
        data = path.read_bytes()
        media_type = mimetypes.guess_type(path.name)[0] or "image/jpeg"
    return {
        "type": "document" if media_type == "application/pdf" else "image",
        "source": {
            "type": "base64",
            "media_type": media_type,
            "data": base64.standard_b64encode(data).decode("utf-8"),
        },
    }


def _text_of(message) -> str:
    if message.stop_reason == "refusal":
        raise LLMError("The AI declined this request.")
    return "".join(b.text for b in message.content if b.type == "text").strip()


def _capped(runner, max_turns: int) -> str:
    """Step through the tool runner one AI reply at a time and stop after max_turns."""
    last = None
    for turn, message in enumerate(runner, start=1):
        last = message
        if turn >= max_turns:
            break
    if last is None:
        raise LLMError("The AI sent no answer.")
    text = _text_of(last)
    if last.stop_reason == "tool_use":   # still wanted more lookups when we stopped it
        text = (text + "\n\n" if text else "") + (
            f"(I stopped after {max_turns} steps. Ask again in smaller pieces if something is missing.)")
    return text


def ask(
    prompt: str,
    tools: list[Callable] | None = None,
    model: Literal["fast", "smart"] = "fast",
    images: list[str | Path | bytes] | None = None,
    system: str | None = None,
    max_tokens: int = 16000,
    max_turns: int | None = None,
) -> str:
    """Send one prompt to the LLM and return its text answer.

    tools: plain Python functions with type hints and a docstring. The AI may
        call them (as many times as it needs) before answering.
    images: file paths or raw bytes, sent along with the prompt.
    max_turns: with tools, the most AI replies (tool rounds) in one go. The run
        stops there, so a confused AI can't loop forever.
    """
    if model not in MODELS:
        raise ValueError(f"model must be 'fast' or 'smart', got {model!r}")

    content: list[dict] = [_image_block(i) for i in images or []]
    content.append({"type": "text", "text": prompt})

    kwargs = dict(
        model=MODELS[model],
        max_tokens=max_tokens,
        system=system or DEFAULT_SYSTEM,
        messages=[{"role": "user", "content": content}],
    )
    if model == "smart":
        kwargs.update(betas=[_FALLBACK_BETA], fallbacks="default")

    client = _get_client()
    try:
        if tools:
            # The SDK's tool runner calls our functions and loops until done.
            runner = client.beta.messages.tool_runner(
                tools=[beta_tool(fn) for fn in tools], **kwargs
            )
            if max_turns is None:
                return _text_of(runner.until_done())
            return _capped(runner, max_turns)
        return _text_of(client.beta.messages.create(**kwargs))
    except anthropic.AuthenticationError as e:
        raise LLMError("The API key in .env was rejected. Check it is correct.") from e
    except anthropic.RateLimitError as e:
        raise LLMError("Too many AI requests right now. Try again in a minute.") from e
    except anthropic.APIConnectionError as e:
        raise LLMError("Could not reach the AI service. Check the internet connection.") from e
    except anthropic.APIStatusError as e:
        raise LLMError(f"AI service error ({e.status_code}): {e.message}") from e


if __name__ == "__main__":
    # Smoke test: uv run python -m src.core.llm
    print("fast :", ask("Reply with exactly: pong"))

    def get_pizza_price(item: str) -> str:
        """Look up the price of a menu item.

        Args:
            item: The menu item name.
        """
        return "$18.50"

    print("tools:", ask("What does a large cheese pizza cost? Use the tool.", tools=[get_pizza_price]))
