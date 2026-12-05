"""Module registry: finds modules in src/modules/ and loads the ones a business enabled.

A module is a package src/modules/<name>/ whose __init__.py exposes:

    MODULE = {
        "name": "inventory",
        "label": {"default": "Inventory", "salon": "Products"},
        "tools": [check_stock, draft_reorder],          # AI-callable
        "handlers": {"job_created": deduct_stock},      # event -> function
        "page": "pages/inventory.py",
    }

Which modules are on for a business lives in Business.config["enabled_modules"].
Enabled names with no package yet (not built) are skipped quietly.
"""

from __future__ import annotations

import importlib
import logging
import pkgutil
from pathlib import Path
from typing import Any, Callable

from src.core import db, events

log = logging.getLogger(__name__)

SRC_DIR = Path(__file__).resolve().parents[1]
MODULES_DIR = SRC_DIR / "modules"
REQUIRED_KEYS = {"name": str, "label": dict, "tools": list, "handlers": dict, "page": str}


class ModuleContractError(ValueError):
    pass


def validate(module: dict[str, Any]) -> None:
    """Raise ModuleContractError if a MODULE dict breaks the contract."""
    for key, kind in REQUIRED_KEYS.items():
        if key not in module:
            raise ModuleContractError(f"MODULE is missing '{key}'")
        if not isinstance(module[key], kind):
            raise ModuleContractError(f"MODULE['{key}'] must be a {kind.__name__}")
    if "default" not in module["label"]:
        raise ModuleContractError("MODULE['label'] needs a 'default' entry")
    for tool in module["tools"]:
        if not callable(tool) or not (tool.__doc__ or "").strip():
            raise ModuleContractError(f"Tool {tool!r} must be a function with a docstring")
    for event, handler in module["handlers"].items():
        if not callable(handler):
            raise ModuleContractError(f"Handler for '{event}' is not callable")
    if not (SRC_DIR / module["page"]).exists():
        raise ModuleContractError(f"Page file {module['page']} does not exist")


def available() -> dict[str, dict[str, Any]]:
    """Every module package that exists on disk, by name."""
    found = {}
    for info in pkgutil.iter_modules([str(MODULES_DIR)]):
        if not info.ispkg:
            continue
        pkg = importlib.import_module(f"src.modules.{info.name}")
        module = getattr(pkg, "MODULE", None)
        if module is None:
            log.warning("src/modules/%s has no MODULE dict; skipping", info.name)
            continue
        validate(module)
        found[module["name"]] = module
    return found


def enabled_for(business: db.Business) -> list[dict[str, Any]]:
    """Modules this business switched on that exist, in config order."""
    names = (business.config or {}).get("enabled_modules", [])
    on_disk = available()
    return [on_disk[n] for n in names if n in on_disk]


def load(business_id: int) -> list[dict[str, Any]]:
    """Load a business's modules and subscribe their event handlers. Safe to call repeatedly."""
    with db.session() as s:
        business = s.get(db.Business, business_id)
        if business is None:
            raise ValueError(f"No business with id {business_id}")
    modules = enabled_for(business)
    for module in modules:
        for event, handler in module["handlers"].items():
            events.subscribe(event, handler)
    return modules


def label(module: dict[str, Any], business_type: str | None) -> str:
    """The module's display name for this kind of business (e.g. 'Products' for a salon)."""
    labels = module["label"]
    if business_type:
        for key in (business_type, business_type.split("_")[-1]):
            if key in labels:
                return labels[key]
    return labels["default"]


def tools_for(business_id: int) -> list[Callable]:
    """All AI-callable tools from a business's enabled modules (for core/agent.py)."""
    return [tool for module in load(business_id) for tool in module["tools"]]
