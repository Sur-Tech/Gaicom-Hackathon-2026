"""Compliance module: licenses, inspections and deadlines (Task rows)."""

from src.modules.compliance.tools import list_deadlines

MODULE = {
    "name": "compliance",
    "label": {"default": "Compliance"},
    "tools": [list_deadlines],
    "handlers": {},
    "page": "pages/compliance.py",
}
