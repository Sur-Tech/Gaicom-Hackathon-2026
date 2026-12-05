"""Reports module: sales by day, top items, margin per item (low margins flagged)."""

from src.modules.reports.tools import get_daily_sales, get_item_margins

MODULE = {
    "name": "reports",
    "label": {"default": "Reports"},
    "tools": [get_item_margins, get_daily_sales],
    "handlers": {},
    "page": "pages/reports.py",
}
