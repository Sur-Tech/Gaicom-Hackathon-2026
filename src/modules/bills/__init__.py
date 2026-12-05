"""Bills module: read invoices with AI, track what's due, pay through approvals.

Listens:  approval_approved (pay_bill), pay_bills_requested
Emits:    bill_added, bill_paid
"""

from src.modules.bills.handlers import on_approval_approved, on_pay_bills_requested
from src.modules.bills.tools import list_bills, propose_bill_payment

MODULE = {
    "name": "bills",
    "label": {"default": "Bills"},
    "tools": [list_bills, propose_bill_payment],
    "handlers": {"approval_approved": on_approval_approved, "pay_bills_requested": on_pay_bills_requested},
    "page": "pages/bills.py",
}
