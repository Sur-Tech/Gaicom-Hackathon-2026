# Amicable

*Gaicom Hackathon 2026 · Team Red Stormz*

> An organizational device that helps in all areas of local business operation.

Amicable answers the phone with an AI receptionist, takes website orders, and runs **both** through one scheduling engine that plans the make line around the restaurant's actual cooks and oven. Every customer, whether they called or ordered online, gets a ready time the kitchen can actually hit, and the kitchen screen tells staff what to start next.

The example customer is **Turano's Pizza Kitchen**. In the app, the demo restaurant is called **Amicable** (`/b/amicable`), and its menu, prices, customers and orders are **sample data**, not Turano's real menu. A second demo business, **Harbor Point Realty** (`/b/harbor-point-realty`), shows the platform beyond restaurants. A banner on each demo business's pages says the information is fictional.

---

## Contents

- [What it does](#what-it-does)
- [Technology stack](#technology-stack)
- [Architecture](#architecture)
- [Installation](#installation)
- [Environment variables](#environment-variables)
- [Sign in with Google](#sign-in-with-google)
- [Forgot password and staying signed in](#forgot-password-and-staying-signed-in)
- [Database setup](#database-setup)
- [Development commands](#development-commands)
- [Running the website](#running-the-website)
- [Talk to Amicable](#talk-to-amicable)
- [Running the kitchen screen](#running-the-kitchen-screen)
- [Testing the phone simulator](#testing-the-phone-simulator)
- [Configuring real Twilio integration](#configuring-real-twilio-integration)
- [How scheduling works](#how-scheduling-works)
- [Automated tests](#automated-tests)
- [Known limitations](#known-limitations)
- [Completed vs. mocked](#completed-vs-mocked)

Also see [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) (three-minute judging demo) and [`docs/FINAL_REPORT.md`](docs/FINAL_REPORT.md) (final report and status checklist).

---

## What it does

| Module | What you get |
|---|---|
| **A. Unified order queue** | One SQLite database for every order, whatever the source. Duplicate-safe (idempotency keys), concurrency-safe (immediate transactions and version checks), with a full event history for each order. |
| **B. Website ordering** | Menu, pizza builder (size, crust, toppings, notes), cart, a live ready-time estimate as you build, checkout, and a live order-tracking page. |
| **C. Scheduling engine** | Not first-in-first-out. It plans prep stations and oven slots, puts the most urgent promise first, batches identical pizzas, never overfills the oven, and lets a new order cut in only if that won't make anyone else late. |
| **D. Shared wait-time quotes** | One backend function (`OrderService.quote`) answers the website, the phone agent and the kitchen header, so they always agree. |
| **E. Kitchen display** | Live board for signed-in team members: recommended start order, START NEXT, batching hints, oven and prep timeline, one-tap status updates, cook and oven-slot controls, and a pickup shelf. |
| **F. AI phone receptionist** | AI agent that takes the order, prices it on the server, quotes the shared wait time, reads it back, and places it only after a clear "yes". Browser voice simulator (speech-to-text and text-to-speech). |
| Stretch | Upsell suggestion in the cart. SMS promo consent captured at checkout (opt-in only, with STOP wording). Owner analytics screen (**Analytics** in the workspace). See [limitations](#known-limitations). |

## Technology stack

- **Runtime:** Node.js 22.5+ (tested on 24); TypeScript everywhere (ESM).
- **Backend:** Fastify 5, `@fastify/static`, `@fastify/cookie`, zod 4 validation.
- **Database:** SQLite through Node's built-in `node:sqlite`, in WAL mode. No database server to install.
- **Real-time updates:** Server-Sent Events, for the kitchen board and customer order pages.
- **AI:** Google Gemini (`gemini-3.6-flash` by default, `gemini-3.5-flash` as the retry model) or Groq (`openai/gpt-oss-120b`; `qwen/qwen3.8-27b` reads images and is the retry model), both through their OpenAI-compatible APIs, using a tool-calling loop. Set `GEMINI_API_KEY` and/or `GROQ_API_KEY` in `.env`. With both, Gemini answers first and Groq takes over if Gemini fails or hits a rate limit (`AI_PROVIDER=groq` swaps them).
- **Frontend:** React 19, React Router 7, Vite 8; plain CSS, with no UI framework.
- **Voice (simulator):** the browser's Web Speech API, for recognition and speech output.
- **Tests:** Vitest 5.

## Architecture

```
 Browser: website ─┐        Browser: phone simulator ─┐        Kitchen tablet ─┐
   /b/:slug/order[/:id]    /b/:slug/call (Web Speech)   /app/kitchen (sign-in)
        │  REST + SSE              │  REST                    │  REST + SSE
        ▼                          ▼                          ▼
 ┌────────────────────────── Fastify API (server/app.ts) ───────────────────────────┐
 │ validation (zod) · rate limits · security headers · account session cookie       │
 │                                                                                  │
 │  CustomerAgent (server/ai/customerAgent.ts)                                      │
 │    AI tool loop   → update_order · get_wait_time · place_order · end_call      │
 │                    │                                                             │
 │                    ▼                                                             │
 │  OrderService (server/restaurant/orders.ts)  ◄── one service for every source    │
 │    priceCart (shared/pricing.ts) — server-side prices only                       │
 │    quote / createOrder / transition / recompute / getBoard                       │
 │                    │                                                             │
 │                    ▼                                                             │
 │  Scheduler (shared/scheduler.ts) — pure, deterministic, unit-tested              │
 │    computeSchedule (plan everything) · quoteNewOrder (fast-track or queue)        │
 └────────────────────┬─────────────────────────────────────────────────────────────┘
                      ▼
            SQLite (server/db.ts): orders, order_items, order_events,
            customers, sms_messages, menu_items, settings
```

- `shared/` is used by both server and browser: menu, pricing, scheduler, types.
- Every status change re-plans the whole kitchen (`recompute`). A 15-second timer does the same, because the passing of time changes the plan.
- Changes are pushed to the kitchen board and to each customer's order page over SSE.

## Installation

```bash
git clone https://github.com/Sur-Tech/Gaicom-Hackathon-2026.git
cd Gaicom-Hackathon-2026
git checkout red-stormz-build
npm install
cp .env.example .env      # then fill in the values (see below)
```

Requires Node.js **22.5 or newer**, for the built-in `node:sqlite`.

## Environment variables

All are documented in [`.env.example`](.env.example). Never commit `.env`.

| Variable | Required | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | For AI features (or Groq) | Google Gemini API key (aistudio.google.com/apikey). The main AI when set. |
| `GROQ_API_KEY` | For AI features (or Gemini) | Groq API key. The AI on its own, or Gemini's backup. Also powers the Orpheus voice. With neither key, everything else works and AI features say they're off. |
| `AI_PROVIDER` | No | `gemini` (default) or `groq`: which one answers first when both keys are set. |
| `GROQ_MODEL` / `GROQ_VISION_MODEL` | No | Override the models (defaults `openai/gpt-oss-120b` and `qwen/qwen3.8-27b`). |
| `PORT` | No | API port, default `3001`. |
| `HOST` | No | Listening interface, default `127.0.0.1`. Use `0.0.0.0` so a phone or tablet on the same Wi-Fi can open the app. |
| `DATABASE_FILE` | No | SQLite file, default `data/stormdesk.db`. |
| `UPLOADS_DIR` | No | Folder for uploaded documents, default `data/uploads`. |
| `COOKIE_SECURE` | No | `true` when served over HTTPS (marks the sign-in cookie Secure). |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | For Google sign-in | All three turn on "Continue with Google". See [Sign in with Google](#sign-in-with-google). |
| `DEMO_PASSWORD` | No | Password for the seeded demo accounts, default `demo-pass-2026`. |
| `APP_URL` | No | Address people open the site at, used in password reset emails. Default `http://localhost:5173` (dev) or `http://localhost:PORT` (production). |
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `EMAIL_FROM` | No | Sends email (password reset links). Without them, reset links are printed in the server terminal. |
| `TRUST_PROXY` | Behind a proxy | Set when the app runs behind a reverse proxy or hosting load balancer: `1` (one proxy in front) or the proxy addresses, e.g. `10.0.0.0/8`. Without it every visitor looks like the proxy, so one person can trip the rate limits for everyone. Leave it empty when visitors connect directly, or anyone could fake their address. |

## Sign in with Google

Optional. Without these settings the sign-in pages show only email and password.

1. In the [Google Cloud console](https://console.cloud.google.com/apis/credentials), set up the OAuth consent screen, then create an **OAuth client ID** of type **Web application**.
2. Under **Authorized redirect URIs**, add the callback for how you run the app:
   - `npm run dev`: `http://localhost:5173/api/auth/google/callback`
   - `npm start` / `npm run demo`: `http://localhost:3001/api/auth/google/callback`
3. Put the values in `.env` (never in code) and restart the server:
   ```
   GOOGLE_CLIENT_ID=....apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   GOOGLE_REDIRECT_URI=http://localhost:5173/api/auth/google/callback
   ```

How it works (`server/googleAuth.ts`): the server runs the OAuth authorization-code flow with PKCE. It checks the `state` value against a signed, single-use, 10-minute cookie (CSRF protection; the signing key is derived from `GOOGLE_CLIENT_SECRET`, so on Vercel a sign-in started on one instance can finish on another), swaps the code for tokens, and verifies the ID token's signature against Google's keys, plus its issuer, audience (must equal `GOOGLE_CLIENT_ID`), expiry and nonce. Only Google-verified emails are accepted. It then starts a normal Amicable session and redirects to a clean URL, so refreshing afterwards does nothing odd.

Accounts: a Google account is matched by its Google ID (stored in `oauth_accounts`), then by email. Signing in with Google as `you@gmail.com` when a password account already uses that email links the two, and the password keeps working. A new Google user gets an account with no password and goes to business setup. To let teammates into the demo businesses, have them sign in with Google once, then add their email under **My Business → Team** while signed in as the demo owner.

## Forgot password and staying signed in

- **Remember me** (on by default) keeps you signed in for 14 days, through refreshes and server restarts. Turned off, the cookie ends when the browser closes and the session expires after 12 hours. The box applies to "Continue with Google" too. With it ticked, the sign-in page also fills in your email next time, and opening the sign-in page while still signed in goes straight to your workspace.
- **Forgot password?** on the sign-in page asks for an email and always gives the same answer, whether or not it has an account. If it does, a one-time link is sent that expires in 20 minutes; asking again cancels the earlier link, and an account gets at most 3 links an hour. Setting a new password signs the account out everywhere, lifts any sign-in lock, and signs you in.
- **No email set up?** The link is printed in the terminal running the server (look for `[auth] ... password reset link`), and the page says so. It is never shown in the browser, so a visitor can't reset someone else's password.
- **Wrong passwords:** 5 for one email within 15 minutes locks sign-in for that email for 15 minutes. It is stored in the database, so it survives restarts, and unknown emails are locked the same way.
- **Last business:** switching businesses saves the choice to your account, so it opens first in any browser.

Only SHA-256 hashes of session and reset tokens are stored, and passwords are hashed with scrypt.

## Database setup

There's nothing to install. On first start the server creates the SQLite file (default `data/stormdesk.db`), creates the schema, and loads the sample menu. `data/` is git-ignored.

**Demo data:** `npm run seed:demo` loads two weeks of realistic order history plus a kitchen in mid-rush. It runs every order through the real order service, so prices, quotes and status histories are genuine. **It only seeds an empty database.** If the target already has orders, it changes nothing and exits.

```bash
DATABASE_FILE=data/demo.db npm run seed:demo
```

It creates two demo owner accounts, both with the password `demo-pass-2026` (or `DEMO_PASSWORD`): `owner@amicable.example` (the Amicable restaurant) and `owner@harborpoint.example` (Harbor Point Realty).

## Development commands

| Command | What it does |
|---|---|
| `npm run dev` | API on :3001 with reload, plus Vite on :5173 (proxies `/api`). Open http://localhost:5173 |
| `npm run build` | Builds the frontend into `dist/` |
| `npm start` | Production mode: one process on :3001 serves the API and the built site |
| `npm run demo` | Build, seed `data/demo.db` (only if empty), then start on :3001 |
| `npm run demo:reset` | Deletes `data/demo.db` so the next `npm run demo` seeds a fresh "right now" rush |
| `npm test` | Runs all automated tests |
| `npm run typecheck` | TypeScript check |

## Running the website

```bash
npm run dev            # http://localhost:5173
# or
npm run build && npm start   # http://localhost:3001
```

1. Open the restaurant's public page (for the demo, `/b/amicable`), go to **Order online** and pick a pizza. Choose size, crust and extra toppings, then add it to the cart.
2. The cart shows server-computed totals and a **live estimated ready time** that refreshes as the kitchen changes.
3. Check out with a name (and optionally a phone number and SMS opt-in). You'll land on the order page, which updates live as the kitchen works.

## Talk to Amicable

Amicable is the business's AI right-hand, and you can talk to it hands-free. Click the red **Amicable** button in the bottom-right corner of any page. It greets you with what's happening right now, then just keeps listening:

**listen → sends after about 1.2 s of silence → thinks → speaks → listens again**

- **Talk over it** to interrupt: it stops speaking and listens (it ignores its own voice coming back through the speakers).
- **End the conversation** by saying "stop", "that's all" or "bye Amicable", tapping **Stop talking**, or pressing Esc.
- **It runs the dashboard for you.** It opens pages ("show me the kitchen"), opens records (a customer, an invoice, a document, an order) and moves orders along ("mark order 412 as ready"). It can also take menu items off or put them back, and work with tasks, customers and documents. Each action appears straight away on screen, with a toast saying what was done.
- **It asks before anything risky.** Taking an item off the menu, or cancelling an order, returns a question first. The server only acts after a clear "yes" in your *next* message, so the model can't skip the question.
- **It only states numbers it looked up.** Every figure comes from a tool result. It doesn't track ingredient stock, so "are we low on anything?" gets an honest answer based on sold-out menu items.
- **Simple commands use no AI at all.** "Yes", "show me X / open X" and "mark order N ready" run directly on the server. That makes them instant, and they don't count against the AI rate limit.
- **Wake word, like Siri:** it's on by default; switch it off with the ear icon in the panel or under **My Business → Amicable's voice**. Just say "Hey Amicable" (or "Hey Amicable, show me the kitchen") on any page while the tab is open. The screen edges glow, a chime plays, and it answers "Yeah?" in its voice, then listens; "that's all" puts it back to waiting.
- **A human voice:** replies are spoken by a natural voice made on the server, and keys never reach the browser. The voices, best first:
  1. **Your own cloned voice.** Add `ELEVENLABS_API_KEY` to `.env`, then go to **My Business → Amicable's voice**. Record about a minute of yourself reading the script shown there, or upload a file, confirm it's your voice, and that's it. Cloning needs ElevenLabs' Starter plan.
  2. **Groq's Orpheus voice**, on the existing `GROQ_API_KEY`. Accept the model's terms once in the Groq console. Pick a voice with `GROQ_TTS_VOICE`.
  3. **The browser's built-in voice**, as the fallback. You can pick the voice and speed in Settings.
- **Personality:** write how Amicable should come across (for example "laid-back, calls me boss, hypes up good days") under **My Business → Amicable's voice**. It changes tone and style only. The safety rules always win.
- **Typing works too:** you can type in the same panel. In browsers without speech recognition (Firefox, for example), the panel switches to typing and says so.

Voice uses the browser's built-in Web Speech API, so there's nothing to install. It works best in **Chrome or Edge on a laptop with headphones**. The chat page (**Amicable** in the sidebar) is the full text version, with the memory panel.

### What Amicable can do now

| Feature | Needs a key? | What happens without it |
|---|---|---|
| **Restaurant dashboard**: greeting, stats, Amicable's take on today, kitchen, weather + expected crowd, needs your attention, notifications | No | — |
| **Weather** (now, next 12 hours, today's high/low) from Open-Meteo, for the business's city (default Millburn, NJ) | No (free, no key) | The card says weather isn't available; the crowd forecast still works |
| **Expected crowd**: customers per hour for the rest of today, from past orders on the same weekday, adjusted for weather, with Low/Normal/Busy/Rush and one tip | No | — |
| **Personalization** under **My Business → Amicable**: what to call you, tone, how chatty, business priorities, email sign-off | No | — |
| **Email** (`send_email`): Amicable writes the email, shows the draft, reads a one-line summary aloud, and sends only after you say yes. Logged to activity. | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` (a Gmail app password works) | Shows the draft and says email isn't connected yet |
| **Phone calls** (`make_call`): one short, one-way message via Twilio. Reads back the number and the exact words, dials only after yes. Logged. | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Says calling isn't connected and offers an email |
| **Desktop notifications + sound**: new order, order waiting too long, item sold out, new customer message, Amicable finished a long task. Turn on under **My Business → Notifications** (the browser asks only when you click the button). Sound and each event can be switched off there. | No | — |

Amicable's tools cover every sidebar page: it can open any of them, and act on kitchen orders, menu availability, tasks, customers, appointments, invoices (create, mark paid/sent/void), expenses, the inbox (who's waiting), finance, weather, crowd, email and calls. It still can't change settings, tool on/off switches, documents' contents, or reply to customers in the inbox for you: it opens those pages instead.

Emails go to an address you say, or to a saved customer's email (add suppliers like "Jersey Dairy" as customers with their email).

### Demo script (about 90 seconds)

Sign in as the demo owner, click **Amicable** in the bottom-right corner, and wait for the greeting. Then say:

1. "Hey Amicable, how's today going?" It answers from live numbers: tasks, orders waiting and this week's sales.
2. "Show me the kitchen." The kitchen board opens.
3. "Mark order *[a number on the board]* as ready." The ticket moves to the pickup shelf and a toast appears.
4. "Are we low on anything?" It explains that stock isn't tracked and says whether anything is sold out.
5. "Take the garlic knots off the menu." It asks first: *"Want me to go ahead?"*
6. "Yes." The menu opens, showing Garlic Knots as sold out.
7. "Open finance." The finance page opens.
8. "That's all." The conversation ends.

Afterwards, put Garlic Knots back in stock on the **Menu** page, or say "put the garlic knots back on the menu".

## Running the kitchen screen

Sign in as the restaurant, turn on **Kitchen Display & Scheduling** in AI Tools, then open **Kitchen** in the sidebar (`/app/kitchen`). Staff need an account on the business team. The board shows:

- **Make line:** active orders in the scheduler's recommended order, with START NEXT, batching hints ("Batch with #N"), "Running late" flags and item notes. Each ticket shows start, oven, plan-ready and promised times.
- **One-tap buttons:** Start → Into oven → Ready → Picked up, plus Cancel. Stale taps from a second tablet are rejected safely, and double taps do nothing.
- **Header:** live clock, the wait time a new order would be quoted, queue size, learned pace, and **cooks / oven slots** controls (changing them re-plans immediately).
- **Line plan:** a 45-minute timeline of each cook and each oven slot, plus the pickup shelf and recently finished orders.

To use it on a tablet, set `HOST=0.0.0.0` and open `http://<laptop-ip>:3001/app/kitchen` (production mode) and sign in.

## Testing the phone simulator

1. Put your key in `.env`: `GEMINI_API_KEY=...` (or `GROQ_API_KEY=...`), then restart the server.
2. Open **`/b/<business-slug>/call`** (for the demo restaurant, `/b/amicable/call`) in Chrome or Edge (best Web Speech support) and press **Call**. Allow microphone access.
3. Talk naturally: *"Hi, can I get a large pepperoni with mushrooms… name's Dev."* The agent asks about anything missing (size, crust), reads the order back with the total, and gives the shared wait time. It places the order only after a clear "yes".
4. The **Captured by the receptionist** panel shows the draft and then the placed order, with links to the customer's tracking page and to the kitchen.
5. No microphone? Type into the text box. It goes through the same path.

Safety rails:

- Prices come only from the server.
- `place_order` requires the latest draft version, a name, and a clear confirmation in the caller's latest words. The draft must also not have changed in that same turn.
- Placing an order is idempotent per call.
- A model error never claims an order that wasn't placed.
- Abuse limits: each visitor can have 3 conversations open at once and each business 60. Conversations opened but never used close after 5 minutes. Each business's public agents can take about 600 AI turns per 10 minutes, which caps AI spend however many addresses are calling.

## Configuring real Twilio integration

Outbound one-way calls from Amicable (`make_call`) are built in: set the three `TWILIO_*` keys in `.env`. **Two-way calls (the AI receptionist answering a real phone) are not implemented in this build.** We used the browser simulator, as the spec allows. The phone agent is transport-independent: `CustomerAgent.start(businessId, "phone", callerNumber)` / `turn(sessionId, businessId, text)` / `end(sessionId, businessId)` take text in and give text out. To connect a real phone number:

1. **Twilio account:** buy a voice-capable number (paid service).
2. **Public HTTPS URL** for the server (a deployed host or a tunnel), with `COOKIE_SECURE=true`.
3. **Voice webhook:** point the number's "A call comes in" webhook to a new route, e.g. `POST /api/twilio/voice`. That route should return TwiML using `<Connect><ConversationRelay url="wss://…/api/twilio/relay" welcomeGreeting="…"/></Connect>`. ConversationRelay handles speech-to-text and text-to-speech.
4. **WebSocket route** `/api/twilio/relay`: on `setup`, call `agent.start(businessId, "phone", callerNumber)`; on each `prompt` message, call `agent.turn(sessionId, businessId, voicePrompt)` and send the reply back as a `text` message; on close, call `agent.end(sessionId, businessId)`.
5. **Verify webhook signatures** with `X-Twilio-Signature` and your `TWILIO_AUTH_TOKEN`. Add `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` to `.env`, and never commit them.

## How scheduling works

All of this is in `shared/scheduler.ts`. It is pure, deterministic and has no I/O.

**Kitchen model.** *N* cooks (prep stations) and *M* oven slots, each holding one pizza or tray. Each menu item has prep minutes (by size, crust and topping count) and bake minutes (by size and crust).

**Planning (`computeSchedule`).** On every change the whole kitchen is re-planned:

1. **Baking orders** keep their oven slots until their remaining bake time is done. An overrun gets a small floor rather than "done already".
2. **Preparing orders** keep their cook for the remaining prep time. A cook who is finished but waiting for the oven isn't counted as still prepping.
3. **Queued orders** are sorted by **latest start time** (promise minus standalone work), so the order that's closest to missing its promise goes first, not simply the oldest. Each goes to the earliest free cook, and its items are booked into oven slots as time intervals, so the oven is never overfilled.
4. **Batching:** identical pizzas within a short window of each other are made together; extra copies cost only 0.6 of the prep time.
5. **Pace learning:** recent orders compare actual prep time with planned prep time. The median ratio (clamped to 0.75–1.5×) scales future prep, so estimates follow the real kitchen.

**Quoting (`quoteNewOrder`).**

- The engine tries the new order **fast-tracked** (urgent), and keeps that only if no existing order becomes later than its promise. Otherwise it **queues** the order behind everyone.
- A small buffer is added.
- When the backlog is large, the quote is marked "busy" and also gives a range.
- With 0 cooks or 0 oven slots, it refuses to quote rather than lie.

**Promise stability.** The original promise (`promised_at`) is never changed; it's kept for accountability. The customer-facing time (`quoted_at`) is revised only when the plan moves **3+ minutes later**, or 10+ minutes earlier for an order that hasn't started. Each revision is logged and shown to the customer ("running a little behind").

## Automated tests

```bash
npm test
```

**77 tests, all passing:**

- `tests/scheduler.test.ts` (16): all the spec's scheduling cases, which are:
  - an empty kitchen;
  - single and multiple orders;
  - oven capacity;
  - workers;
  - a large order not blocking small ones unfairly;
  - in-progress orders being locked;
  - overruns;
  - batching;
  - zero capacity;
  - determinism.

  Also a **minute-by-minute kitchen simulation** proving no order starves, plus the busy range.
- `tests/backend.test.ts` (26):
  - service lifecycle, validation, idempotency, stale versions, ETA revisions, pace;
  - phone tool guards and pricing;
  - public AI agent limits: conversations per visitor and per business, freeing unused ones, the per-business turn budget;
  - HTTP: 10 concurrent orders plus duplicate retries, rate limiting, ignoring client-sent prices, order-token access.
- `tests/platform.test.ts` (24): accounts, sign-in limits and proxy handling, onboarding, tenant isolation and roles, cross-site request blocking, workspace tools (invoices, appointments, uploads), and AI features with a scripted model.
- `tests/groq.test.ts` (7): translating to and from Groq's API, retries, and tool-call handling.
- `tests/acceptance.test.ts` (4): end-to-end scenarios over the real HTTP API with one database, including **the spec's 13-step restaurant scenario**: website order → phone call → both on one board → plan order → estimates → phone and web each report their estimate → kitchen overrun re-plans the other order → start and complete → queue updates. The only stand-in is the language model, which is scripted to call the agent's real tools.

## Known limitations

- **Phone:** only the browser simulator; Twilio is documented but not built. A live AI call needs `GEMINI_API_KEY` or `GROQ_API_KEY`, and the automated tests use a scripted model.
- **Pickup only, pay at the counter.** There is no online payment and no delivery.
- **Sample data:** not Turano's real menu or prices; the realty listings and contacts are fictional too.
- **SMS promotions:** consent (opt-in time and source) and the `sms_messages` table exist, but no sending: no Twilio SMS, no campaign screen, no STOP handler yet.
- **Single process and SQLite:** right for one restaurant, not multiple locations. Phone sessions are kept in memory, so a restart drops in-progress calls (placed orders are safe in the database).
- **Web Speech recognition** quality depends on the browser; it is best in Chrome or Edge.

## Completed vs. mocked

| Feature | Status |
|---|---|
| Unified order database and queue, idempotency, concurrency safety | **Real** |
| Website ordering and live order tracking | **Real** |
| Scheduling engine, shared quotes, ETA revisions, pace learning | **Real** |
| Kitchen display with live updates and status controls | **Real** |
| AI phone agent (AI tool loop, guards, order placement) | **Real**; needs an API key to run live |
| Phone line | **Mocked**: browser voice simulator instead of a phone number |
| Payments | Not in scope (pay at the counter) |
| SMS promotions | **Consent capture only**; sending not built |
| Owner analytics | **Implemented** (`/app/insights`), on two weeks of seeded history |
| Menu and prices | **Sample data** |
