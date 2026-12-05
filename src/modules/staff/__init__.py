"""Staff module: weekly shift grid + staffing suggestion from job volume by weekday."""

from src.modules.staff.tools import get_schedule, suggest_staffing

MODULE = {
    "name": "staff",
    "label": {"default": "Staff"},
    "tools": [get_schedule, suggest_staffing],
    "handlers": {},
    "page": "pages/staff.py",
}
