# Final report — Amicable (Team Red Stormz)

*Status as of Friday, December 4, 2026 (demo-ready deadline). Branch: `red-stormz-build`.*

> **Historical snapshot.** This report describes the first, single-restaurant build. Since then the app became a multi-business platform: AI runs on Groq (`GROQ_API_KEY`), staff sign in with their own accounts instead of a kitchen PIN, and each business has its own public pages under `/b/<slug>`. For current setup, see the [README](../README.md) and the [demo script](DEMO_SCRIPT.md); section 10 below has been updated to match.

## Status checklist

| # | Item | Status |
|---|---|---|
| A | Unified order model and queue (one DB, idempotency, concurrency, real-time) | **Tested** |
| B | Website ordering (menu, builder, cart, live estimate, checkout, tracking) | **Tested** (browser and API) |
| C | Intelligent scheduling engine (not FIFO) with tests | **Tested** (16 unit tests and a kitchen simulation) |
| D | Shared live wait-time quotes (one backend function) | **Tested** |
| E | Live kitchen display with status controls | **Tested** (browser board and API lifecycle) |
| F | AI phone receptionist (browser voice simulator) | **Implemented.** Tool path tested with a scripted model; **a live Claude call is blocked** until `ANTHROPIC_API_KEY` is in `.env` |
| — | 13-step end-to-end acceptance test | **Tested** (passes; phone step uses the scripted model) |
| — | Reliable demo dataset (`npm run demo`) | **Tested** |
| — | README, `.env.example`, demo script, this report | **Implemented** |
| S1 | Upselling | **Implemented** (garlic-knots or 2-liter suggestion in the cart) |
| S2 | Owner analytics from real stored data | **In Progress** (data and query exist; no screen) |
| S3 | Promotional SMS (mocked, consent and opt-out) | **In Progress** (opt-in consent captured; sending and STOP not built) |
| — | Push branch to GitHub | **Implemented** (`origin/red-stormz-build`) |

## 1. What the audit found

The repository was effectively empty: a placeholder `README.md` (three lines) and three commits (`Initial commit`, two README edits). There was no code, no database, no secrets and nothing to migrate, so the project was built from scratch.

## 2. Cleanup and approvals

- **Nothing was deleted or reset.** The README was rewritten, keeping the team's tagline.
- Approved by the team: the stack, the Anthropic key going in `.env`, the browser voice simulator instead of Twilio, and pushing the branch. Exact words: "approved use, .env, browser simulator and yes push".
- **No paid services were added.** Claude API usage is billed to the team's own key, and only when the phone simulator is used.
- The demo seed **refuses to touch a database that already has orders**. `npm run demo:reset` deletes only the demo file `data/demo.db`, and only when a person runs it.

## 3. Bugs found and fixed

Found by the minute-by-minute kitchen simulation test:

1. **Overrun floor applied too early.** An order still within its planned prep time was treated as overrunning, which pushed everything behind it. Now the floor applies only once elapsed time is past the planned time (prep and bake).
2. **A prepped order waiting for a full oven blocked its cook.** The cook was planned as busy until the oven freed. Now the planner detects "prepped and waiting for the oven" and frees the cook.
3. **Off-by-floor comparison** in that check (`> now + floor`) → `> now + ε`.

Found while testing:

4. Concurrent-order test exposed the order rate limit applying to the test itself → the limit is configurable, and spam limiting has its own test.
5. Seeded demo started with orders already late (pace 1.45×) → live seed steps now run on pace with the plan.
6. Kitchen timeline labels overlapped the bars → labels moved to their own column.

## 4. Features implemented

See the README's [What it does](../README.md#what-it-does). In short:

- web ordering with live estimate and tracking;
- one shared order service;
- a scheduling engine with fast-track-or-queue quoting, batching, oven-slot booking, pace learning and stable promises;
- a PIN-protected live kitchen board with one-tap status updates and capacity controls;
- a Claude phone agent with strict tools and confirmation guards;
- a browser voice simulator;
- an upsell suggestion;
- SMS opt-in consent capture.

Security:

- server-side pricing only;
- zod validation;
- rate limits;
- a signed `httpOnly`, `SameSite=strict` kitchen cookie;
- per-order access tokens compared in constant time;
- CSP and security headers;
- 64 KB body limit;
- no secrets in code.

## 5. Database and backend

- **SQLite** (built-in `node:sqlite`, WAL mode). Tables:
  - `orders` (unique idempotency key and payload hash, status CHECK, `promised_at`/`quoted_at`, plan estimates, actual prep minutes, `version` for optimistic locking, access token);
  - `order_items`;
  - `order_events` (full audit trail, including ETA revisions);
  - `customers` (unique phone, `sms_opt_in`, opt-in and opt-out timestamps);
  - `sms_messages`, `menu_items`, `settings`.
- **Writes** use `BEGIN IMMEDIATE` transactions. Reusing an idempotency key with a different payload returns 409. Stale kitchen taps return 409, and double taps are no-ops.
- **Fastify API** with Server-Sent Events for the kitchen board and customer pages. The whole kitchen is re-planned on every change and every 15 seconds.

## 6. Scheduling logic and test results

Covered in the README's [How scheduling works](../README.md#how-scheduling-works). Results: **`npm test` passes 39 of 39** (16 scheduler, 22 backend/HTTP, 1 acceptance), and `npm run typecheck` is clean. The scheduler tests cover:

- every scheduling case the spec requires;
- a fairness trio, including a kitchen-following simulation that shows no order starves under a steady stream of small orders;
- determinism;
- refusing to quote with zero capacity;
- the busy range.

## 7. Phone integration status

- **Agent:** Claude (`claude-opus-5-5`), with tools `update_order`, `get_wait_time`, `place_order` and `end_call`.
  - Server-side pricing; the quote comes from the same function the website uses.
  - `place_order` requires the latest draft version, a name, a draft that didn't change in the same turn, and a clear "yes".
  - Placing an order is idempotent per call.
  - After a model error, the agent never claims an order that wasn't placed.
- **Transport:** browser voice simulator (Web Speech recognition and speech output, with a typed fallback).
- **Tested:** the guards and pricing (unit tests) and the full call → order → kitchen path (acceptance test with a scripted model).
- **Not yet tested:** a live call with a real Claude response. **Action:** add `ANTHROPIC_API_KEY` to `.env`, restart, and make one call on `/phone`.
- **Twilio:** not built. Integration steps are in the README.

## 8. End-to-end testing results

- **Automated:** `tests/acceptance.test.ts` runs all 13 spec steps over the HTTP API on one database, and they pass:
  - a website order and a phone call (two turns: read-back, then "yes") both land on the same board;
  - the plan orders them without overlapping the single cook or overfilling the oven;
  - both estimates fall between 10 and 60 minutes, and the phone reply's time matches the kitchen's quoted time;
  - a 10-minute prep overrun pushes the other order's plan back by at least 9 minutes and records a customer-facing revision, while the original promise stays fixed;
  - start through completion moves the order to "recent" and frees the cook.
- **Manual, in a browser** (production build):
  - built a 2× large pepperoni with mushrooms and a note, and the price matched the server ($44.78);
  - the live estimate showed; checkout opened the tracking page with the same time;
  - the kitchen board showed all orders in plan sequence, with the oven and cook timeline.
- **Manual, through the API:** drove an order through Start → Into oven → Ready → Picked up while watching the customer's live stream receive each status.

## 9. Remaining limitations

See the README's [Known limitations](../README.md#known-limitations). The main ones:

- browser simulator instead of a phone line;
- the live Claude call is still to be run with the team's key;
- no SMS sending or analytics screen;
- sample menu; pay at the counter;
- one shared kitchen PIN;
- phone sessions are kept in memory.

## 10. Running the demo

```bash
npm install
cp .env.example .env         # set GROQ_API_KEY
npm run demo:reset && npm run demo
# Website  http://localhost:3001/b/amicable/order
# Phone    http://localhost:3001/b/amicable/call
# Kitchen  http://localhost:3001/app/kitchen   (sign in: owner@amicable.example / demo-pass-2026)
```

## 11. Three-minute demo script

See [`docs/DEMO_SCRIPT.md`](DEMO_SCRIPT.md).
