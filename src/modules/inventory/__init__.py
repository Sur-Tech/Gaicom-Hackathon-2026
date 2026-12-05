"""Inventory module: stock levels, recipe deductions, low-stock reorders, sold-out items, shelf photos.

Listens:  job_created, job_status_changed, approval_approved, reorder_requested
Emits:    supply_low, stock_counted, delivery_received, offering_availability_changed
"""

from src.modules.inventory.handlers import (
    on_approval_approved, on_job_created, on_job_status_changed, on_reorder_requested,
)
from src.modules.inventory.tools import check_stock, draft_reorder, low_stock_items

MODULE = {
    "name": "inventory",
    "label": {"default": "Inventory", "salon": "Products"},
    "tools": [check_stock, low_stock_items, draft_reorder],
    "handlers": {
        "job_created": on_job_created,
        "job_status_changed": on_job_status_changed,
        "approval_approved": on_approval_approved,
        "reorder_requested": on_reorder_requested,
    },
    "page": "pages/inventory.py",
}
