"""Orders module: take orders (or bookings), rank the work queue, track status.

Emits:
    job_created         {business_id, job_id, channel, customer_id, total, pickup, items:[{offering_id, qty}]}
    job_status_changed  {business_id, job_id, old, status}
"""

from src.modules.orders.tools import get_open_orders, get_sales_summary

MODULE = {
    "name": "orders",
    "label": {"default": "Orders", "salon": "Appointments"},
    "tools": [get_open_orders, get_sales_summary],
    "handlers": {},
    "page": "pages/orders.py",
}
