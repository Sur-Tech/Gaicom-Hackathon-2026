"""Offline checks for core.llm (no API calls)."""

import pytest

from src.core import llm


def test_missing_key_gives_clear_error(monkeypatch):
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr(llm, "_client", None)
    with pytest.raises(llm.LLMError, match="ANTHROPIC_API_KEY"):
        llm.ask("hi")


def test_bad_model_name():
    with pytest.raises(ValueError):
        llm.ask("hi", model="huge")


def test_image_block_from_bytes():
    block = llm._image_block(b"\xff\xd8fake")
    assert block["type"] == "image"
    assert block["source"]["media_type"] == "image/jpeg"


def test_pdf_becomes_document_block(tmp_path):
    pdf = tmp_path / "invoice.pdf"
    pdf.write_bytes(b"%PDF-1.4 fake")
    block = llm._image_block(pdf)
    assert block["type"] == "document" and block["source"]["media_type"] == "application/pdf"
