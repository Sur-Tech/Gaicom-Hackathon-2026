# AGENTS.md — rules for every person and AI working on this repo

Read this whole file before writing any code. If something here conflicts with what you were asked, stop and ask the human.

## What we're building

An AI management suite for small businesses (Gaicom Hackathon 2026, theme "AI for Local Businesses", local focus: Millburn, NJ).
It runs the admin side of ANY small business: orders/appointments, inventory and supplies, bills, staff, customers, reports, compliance.

Key ideas:
- **Works for any business.** Everything is built on six universal building blocks (below). Business-specific setup lives in data (`Business.config`), never in code.
- **Onboarding interview.** The AI interviews the owner and writes their config (enabled modules, labels, rules).
- **Plain-English automations.** Owner types "every Friday, if boxes are low, email Jake's Supply" → saved as a workflow.
- **AI drafts, owner approves.** Every action involving money goes to the approvals inbox. Owner-set limits can auto-approve small amounts.
- **Efficient.** Regular code does math and rules (stock counts, ranking, totals, dates). The LLM only does messy work (reading invoices/emails, chat, drafting text, turning English into rules).

Deadline: **Sat Dec 5, 2026, 6:00 PM EST** (target submit 4:00 PM). Working demo beats perfect code.

## Stack

- Python 3.12 (managed with `uv`; 3.14 is too new for some packages)
- Streamlit (multipage UI), SQLite via SQLAlchemy 2.x, `python-dotenv`
- One LLM provider behind `core/llm.py` (key in `.env`, never committed)

## Repo layout

```
AGENTS.md  CLAUDE.md  GEMINI.md  README.md  pyproject.toml  .env.example
website/              # existing landing page — do not touch unless asked
src/
  app.py              # Streamlit entry: business picker + command center
  core/
    db.py             # SQLAlchemy models + session helper
    llm.py            # ask(prompt, tools=None, model="fast"|"smart", images=None)
    events.py         # emit(event, **data) / @on(event)
    approvals.py      # propose(...), approve(id), reject(id)
    registry.py       # loads enabled modules for a business
    agent.py          # chat agent: collects tools from enabled modules
  modules/<name>/
    __init__.py       # exposes MODULE dict (see contract)
    logic.py          # plain functions
    tools.py          # functions the AI may call (typed, with docstrings)
    handlers.py       # event handlers
  pages/              # one thin Streamlit page per module
  seed/               # pizza_shop.py, hair_salon.py
tests/
```

Modules: `onboarding, orders, inventory, bills, staff, customers, reports, compliance, automations`.

## Data model (core/db.py) — every table has `business_id`

| Table | Key fields |
|---|---|
| Business | name, type, config (JSON: enabled_modules, labels, rules e.g. auto_approve_limit) |
| Offering | name, price, prep_minutes, category |
| Supply | name, unit, qty_on_hand, reorder_point, reorder_qty, supplier_id, unit_cost |
| Recipe | offering_id, supply_id, qty (supply used per 1 offering) |
| Person | name, role (customer/staff/supplier), phone, email, notes |
| Job | customer_id, channel (web/phone/walk_in), status, scheduled_for, priority_score, created_at |
| JobItem | job_id, offering_id, qty |
| Money | direction (in/out), amount, due_date, status, category, vendor, source_file |
| Task | title, due_date, assignee_id, status, kind (general/compliance/maintenance) |
| Shift | staff_id, start, end |
| Approval | module, action_type, payload (JSON), summary, status (pending/approved/rejected/done), created_at |
| Automation | description (owner's words), trigger, conditions (JSON), action (JSON), enabled |
| EventLog | event_type, payload (JSON), created_at |

A "Job" is any unit of customer work: a pizza order, a haircut booking, a repair visit. Labels come from config.

## Module contract

```python
MODULE = {
    "name": "inventory",
    "label": {"default": "Inventory", "salon": "Products"},
    "tools": [check_stock, draft_reorder],          # AI-callable
    "handlers": {"job_created": deduct_stock},      # event -> function
    "page": "pages/inventory.py",
}
```

## Hard rules

1. **Only edit your own module** (`src/modules/<name>/`, `src/pages/<name>.py`, its tests). Need a change in `core/`? Ask the human; don't edit it.
2. **Modules never import each other.** Communicate only through `events.emit(...)` / `@on(...)` and the shared tables.
3. **Every money action goes through `approvals.propose(...)`.** Never pay, order or send money directly.
4. **All LLM calls go through `core.llm.ask`.** Never import a provider SDK anywhere else.
5. **Never commit `.env`, API keys or `*.db` files.**
6. **Use the existing tables.** No new tables without the human's OK.
7. Code must work for BOTH seed businesses (pizza shop and hair salon). Never hard-code "pizza".
8. Small commits, clear messages: `inventory: deduct stock on job_created`.
9. Write at least one test per tool in `tests/`.
10. Branch per module (`feat/<name>`), PR into `main`. `main` must always run.

## Commands (keep README in sync)

```
uv sync
uv run python -m src.seed.pizza_shop     # or however the seed is wired — document it
uv run streamlit run src/app.py
uv run pytest
```

## Build order

- Phase 0 (core, one person): db, seed data, llm, events, approvals, registry, app shell, one dummy module proving the contract.
- Phase 1: orders, inventory, bills, onboarding, salon seed.
- Phase 2: command center (briefing + approvals inbox), agent chat, automations, staff, customers, reports, compliance, "snap the shelf" (photo → stock counts).
- If short on time, priority: core → orders → inventory → approvals → onboarding → agent chat → automations → bills → the rest.
