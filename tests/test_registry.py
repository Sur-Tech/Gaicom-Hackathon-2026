"""The module registry: discovery, the MODULE contract, loading tools + handlers, labels."""

import pytest

from src.core import events, registry
from src.modules.inventory import MODULE as INVENTORY
from src.modules.orders import MODULE as ORDERS

BUILT = {"orders", "inventory", "bills", "automations", "reports", "staff", "compliance"}


def test_every_built_module_is_found_and_valid():
    found = registry.available()
    assert BUILT <= set(found)
    for m in found.values():
        registry.validate(m)


def test_contract_violations_are_caught():
    with pytest.raises(registry.ModuleContractError):
        registry.validate({**ORDERS, "tools": [lambda: None]})          # no docstring
    with pytest.raises(registry.ModuleContractError):
        registry.validate({k: v for k, v in ORDERS.items() if k != "page"})
    with pytest.raises(registry.ModuleContractError):
        registry.validate({**ORDERS, "page": "pages/nope.py"})
    with pytest.raises(registry.ModuleContractError):
        registry.validate({**ORDERS, "label": {"salon": "x"}})           # needs a default


def test_only_enabled_modules_load(business_id):
    loaded = [m["name"] for m in registry.load(business_id)]
    assert loaded == ["orders", "inventory"]
    names = [t.__name__ for t in registry.tools_for(business_id)]
    assert "get_open_orders" in names and "check_stock" in names and "list_bills" not in names
    assert INVENTORY["handlers"]["job_created"] in events.handlers_for("job_created")


def test_label_per_business_type():
    assert registry.label(INVENTORY, "hair_salon") == "Products"
    assert registry.label(INVENTORY, "pizza_shop") == "Inventory"
    assert registry.label(ORDERS, "hair_salon") == "Appointments"
