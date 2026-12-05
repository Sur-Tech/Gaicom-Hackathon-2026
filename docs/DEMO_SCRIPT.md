# Three-minute demo script — Team Red Stormz

## Setup (do this 15 minutes before judging)

1. Put the Groq key in `.env` (`GROQ_API_KEY=…`).
2. Get a fresh "right now" rush. The seeded orders are timed relative to when the seed runs.
   ```bash
   npm run demo:reset   # deletes only data/demo.db (demo data)
   npm run demo         # build + seed + start on http://localhost:3001
   ```
3. Open three Chrome windows side by side:
   - **Kitchen:** `http://localhost:3001/app/kitchen`. Sign in as `owner@amicable.example` (password `demo-pass-2026`) and leave it full screen on the right.
   - **Phone:** `http://localhost:3001/b/amicable/call`. Allow the microphone ahead of time.
   - **Website:** `http://localhost:3001/b/amicable/order`.
4. Do one test call and check the speakers and mic. Close the test order with **Picked up** on the kitchen screen.
5. **Backup plan:** if the venue mic fails, type into the phone page's text box; it uses the same path. If the Wi-Fi or the API fails, run `npm test -- tests/acceptance.test.ts --reporter=verbose` on screen. It runs the whole 13-step scenario, including a scripted phone call.

---

## 0:00–0:30 — The problem (Kitchen window visible)

> "Turano's is a busy local pizza shop. Tonight the phone is ringing, web orders are coming in, and two cooks share one oven. Phone orders go on a paper ticket, web orders on a tablet, and the person on the phone guesses: '20 minutes?' Guess wrong and customers wait at the counter or their pizza goes cold. Amicable puts the phone, the website and the kitchen on **one queue and one schedule**, so every quote comes from the kitchen's real plan."

Point at the board: a rush is already in progress, with orders in the oven, one prepping, a few queued, and one on the pickup shelf.

## 0:30–1:15 — AI phone ordering (Phone window)

Press **Call**. The receptionist greets you. Say:

> "Hi, can I get a large pepperoni with mushrooms, thin crust?"

- The agent asks for your name. → "It's Dev."
- It reads the order back with the **server-computed total** and **the wait time from the scheduler**, then asks you to confirm.
- Say: **"Yes, that's right."** → It gives the order number and ready time.

Narrate: "It can't place anything until I clearly say yes, and the price comes from our server, not the AI." Point at **Captured by the receptionist**, which shows the order and the number.

## 1:15–1:45 — Website ordering (Website window)

- Click **Customize** on **Turano's Supreme**, pick **X-Large**, and **Add to order**. Accept the **garlic knots** suggestion (the upsell).
- Point at **Estimated ready**: "Same engine, live estimate."
- Name "Maria" → **Place order**. The tracking page opens and updates live.

## 1:45–2:30 — Kitchen intelligence (Kitchen window)

- "Both new orders, phone and web, are on the same screen." Point at the **Phone** and **Web** source badges.
- "This isn't first-come-first-served. The engine puts first whichever order is closest to missing its promise. The yellow **START NEXT** is what the cook does next." Point out any **Batch with #N** hint.
- **Line plan:** "Each oven slot holds one pizza. The plan never overfills the oven, and two cooks work in parallel."
- Each ticket shows **Start / Oven / Plan ready / Promised**. "The plan is ahead of every promise."
- Press **−** on cooks (2 → 1): the queue quote in the header jumps. "A cook calls out sick and every estimate follows." Press **+** to put it back.

## 2:30–3:00 — The value (Kitchen, then Website)

- On the **START NEXT** order, tap **Start**, then **Into oven**. The plan re-flows and the next order moves up.
- Tap **Ready** on an oven order. It moves to the pickup shelf, and the customer's tracking page (switch to it) flips to **Ready for pickup!**
- Close:
  > "One queue, honest wait times, no paper tickets. When the kitchen runs behind, customers get an updated time automatically instead of an angry phone call. That's less work at the counter and fewer cold pizzas. Everything you saw is real and running, except the phone line itself, which is a browser simulator today; Twilio plugs into the same agent."

---

## Honest disclosures (if judges ask)

- **Phone:** a browser voice simulator rather than a real phone number. The agent is a real AI model (via Groq) with real tool calls; the Twilio wiring is documented in the README but not built.
- **Menu:** sample data, not Turano's real menu or prices.
- **SMS promotions:** opt-in consent is captured; sending is not built.
- **Owner analytics:** the data is stored (two weeks of seeded history), but there is no screen.
- **Payment:** pay at the counter.
