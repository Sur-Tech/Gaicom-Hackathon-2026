# Gaicom-Hackathon-2026 · BizAgent

An AI management suite for small local businesses (Millburn, NJ): orders, inventory, bills,
staff, reports, compliance and plain-English automations. **The AI drafts, the owner approves.**
The demo business is a fictional restaurant, *Millburn Slice House*.

Read [AGENTS.md](AGENTS.md) before writing any code. It holds the rules and the module contract.

## Setup (once)

Needs [uv](https://docs.astral.sh/uv/). uv downloads Python 3.12 for you.

```
uv sync                         # creates .venv with Python 3.12 + all dependencies
cp .env.example .env            # Windows PowerShell: Copy-Item .env.example .env
```

Then open `.env` and paste your Anthropic API key after `ANTHROPIC_API_KEY=`.
`.env` is git-ignored. Never commit it. Without a key the app still runs; AI buttons show
"add your key" and reorder emails fall back to a template.

## Run

```
uv run python -m src.seed.pizza_shop    # load the demo restaurant (safe to re-run; resets it)
uv run streamlit run src/app.py         # open http://localhost:8501
uv run pytest                           # run the tests (no API key needed; the AI is faked)
uv run python -m src.core.llm           # one live LLM call, to check your API key works
uv run python -m src.seed.make_samples  # (optional) redraw the sample invoice + shelf photo
```

The database is a SQLite file at `data/app.db` (git-ignored). Delete it to start from scratch.
**Re-run the seed right before a demo**: today's orders are placed relative to the current time.

## What's in it

| Page | What it does | AI? |
|---|---|---|
| Command center | Greeting, the day in plain sentences, today's numbers, approvals (Approve / Edit / Reject), bills and deadlines | "Write a fuller briefing": 5 bullets written only from real numbers |
| Ask BizAgent | Chat. The agent calls module tools for every number and shows which ones it used | yes |
| Orders | New order form; work queue ranked by wait, promised time, prep time and size; big Start / Ready buttons; estimated ready time | no |
| Ingredients (inventory) | Stock drops with each order (via recipes); low-stock reorders drafted per supplier and sent to approvals; deliveries; "86" sold-out items; **Snap the shelf** | supplier emails, shelf photo counts |
| Bills | Upload an invoice (image or PDF), AI fills vendor / amount / due date / category, you confirm; Pay goes to approvals | invoice reading |
| Automations | Type a rule in English, see it back in plain English, save, Run now; schedules run on their own while the app is open | English → rule |
| Crew (staff), Reports, Compliance | Shift grid + suggested staffing by weekday; sales by day, best sellers, margin per item; deadlines | no |

Every money action (reorders, bill payments) goes through `core/approvals.py`. Amounts at or under the
business's auto-approve limit ($50 for the demo) are approved automatically.

## 2-minute demo script

Run `uv run python -m src.seed.pizza_shop`, then `uv run streamlit run src/app.py`.

1. **Command center** (10 s). "Good evening. Here's tonight." The day in two sentences, 4 numbers, and
   2 requests already waiting for her OK. Click **Write a fuller briefing**: five bullets, every number real.
2. **New order → queue** (25 s). *Orders* → customer *Mike DeLuca* (booster club), *Phone*, add
   **6× Large Pepperoni Pie**, *Ready by → Set a time* about an hour from now → *Place order*. Then a walk-in
   **1× Cheese Slice**, ASAP. The slice is ranked *ahead* of the big order: small orders don't get stuck
   behind a catering order that isn't due yet (each ticket shows its estimated ready time). Click **Start**,
   then **Mark ready**.
3. **Stock drops → low stock** (15 s). *Ingredients*: mozzarella, dough and boxes went down by the recipe
   amounts. The *Running low* card lists what's at or below its reorder point.
4. **Reorder approval** (20 s). *Draft reorder emails* → AI writes one email per supplier → *Send for approval*.
   The small produce order (under $50) is auto-approved; the big one waits. Back on the Command center,
   **Edit** it (change a qty, the total updates) → **Approve**. *Ingredients → On order → Mark received* adds the stock.
5. **Chat question** (15 s). *Ask BizAgent* → "What sold most this week?" then "Are we low on anything?"
   The muted "used: …" line under each answer names the tools it called; *Show the data* opens them.
6. **Snap the shelf** (20 s). *Ingredients → Snap the shelf → Use the sample photo → Count it*. Fix a number
   if needed, untick anything wrong → *Update*.
7. **New automation** (15 s). *Automations* → type "every Friday 2pm, if mozzarella < 10 lbs, draft a reorder
   to the dairy supplier" → *Turn it into a rule* → read it back → *Yes, save it* → **Run now**.
   It checks live stock: after the shelf count mozzarella is ~30 lb, so it says "conditions not met".
   That's the point: it only acts when the rule is true. To see it fire, use "< 40 lbs" instead.
8. Bonus if time: *Bills → Use the sample invoice → Read it for me → Looks right, save it → Pay*.

## Project structure

```
src/
  app.py              # Streamlit entry: business picker, command center, navigation
  core/
    db.py             # SQLAlchemy models (all tables) + session() helper
    llm.py            # ask(prompt, tools=None, model="fast"|"smart", images=None): the only LLM caller
    events.py         # emit(event, **data) / @on(event)
    approvals.py      # propose / approve / reject / update / mark_done
    registry.py       # finds modules and loads the ones a business enabled
    agent.py          # chat agent: tools from every enabled module, bound to the business
  modules/<name>/     # orders, inventory, bills, automations, staff, reports, compliance
    __init__.py       # MODULE dict (contract in AGENTS.md)
    logic.py          # plain functions
    tools.py          # AI-callable functions (typed, with docstrings)
    handlers.py       # event handlers
  pages/              # one thin Streamlit page per module + agent.py (chat)
  seed/               # pizza_shop.py, sample_invoice.png, sample_shelf.jpg, make_samples.py
  assets/             # logo, icon, style.css
tests/                # one test file per module + core
website/              # landing page (static HTML)
```

How modules talk (they never import each other):

```
orders --job_created--> inventory (deduct stock) --supply_low--> automations
automations --reorder_requested--> inventory (draft email -> approvals)
automations --pay_bills_requested--> bills (-> approvals)
approvals --approval_approved--> inventory (send reorder) / bills (mark paid)
app.py --clock_tick (every minute)--> automations (run due schedules)
```

## Look and feel

Black and white, like a printed menu: white paper, black ink, hairline rules. Status is shown with
fill and shape (outline = new, grey = in progress, black = ready), urgency with a black dot and bold.
The only color is red, for error text.

- `.streamlit/config.toml`: the theme. Colors, Inter, sizes, radius, table colors, and Streamlit's
  badge/alert palette flattened to grey. Do as much as possible here.
- `src/assets/style.css`: only what the theme can't do (serif page title, metric strip, list rows,
  kitchen tickets, chat bubbles, sidebar). Stable selectors only: `data-testid` and `st-key-*`.
  It's injected as HTML: never put angle brackets in it, even in comments.
- `src/ui.py`: the shared pieces every page uses (`page_header`, `section`, `metrics`, `status_pill`,
  `empty_state`, `rows`, `money`, `day`). Use these instead of hand-written HTML.
- `uv run python scripts/shoot.py` screenshots every page at 1440×900 and 390×844 into
  `screenshots/` (app must be running; `extras` adds the order form, reorder drafts, edit dialog and chat).
  Restart Streamlit after editing `src/ui.py` or `config.toml`; it doesn't reload those on its own.

## Writing a module page

Pages run through `app.py`, which owns the business picker. Start every page with:

```python
business_id = st.session_state.get("business_id")
if business_id is None:
    st.switch_page("app.py")
```

Use the business's own words from `Business.config["labels"]` (e.g. "Orders", "Ingredients"), never
hard-coded ones, so the same page works for a hair salon. Then build it from `src/ui.py`:
`ui.page_header(...)`, `ui.metrics([...])`, `ui.section(...)`, and `ui.empty_state(...)` for empty lists
(one calm sentence plus the next step). Sentence case, money as `$1,240.50`, dates as `Fri, Dec 4`.

## Website

Double-click `website/index.html` to open the landing page in your browser.
