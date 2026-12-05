"""Customers module (placeholder): reads customer records (Person rows, role="customer").

A first version so the AI control center can answer customer questions. Visits, loyalty and
messages come later, once the owner decides what this module should do.
"""

from src.modules.customers.tools import find_customers, list_customers

MODULE = {
    "name": "customers",
    "label": {"default": "Customers", "salon": "Clients"},
    "tools": [list_customers, find_customers],
    "handlers": {},
    "page": "pages/customers.py",
}
