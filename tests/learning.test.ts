// Amicable learns from the owner (emails, reorders, check-ins, answers to suggestions) and from
// the business data, offers learned habits proactively, and forgets on request.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { Assistant } from "../server/ai/assistant";
import { Mailer } from "../server/mailer";
import { parseReorder } from "../server/ai/learning";

const SAT = Date.parse("2026-12-05T15:00:00Z"); // Saturday, 10 AM New York
const WEEK = 7 * 86_400_000;

describe("parseReorder", () => {
  it("finds the amount and item in a reorder email", () => {
    expect(parseReorder("Hi team,\nCould you send 20 pounds of whole-milk mozzarella with Friday's delivery?")).toEqual({ qty: 20, unit: "pounds", item: "mozzarella" });
    expect(parseReorder("Reorder: 3 cases of pizza boxes")).toEqual({ qty: 3, unit: "cases", item: "pizza boxes" });
    expect(parseReorder("Thanks for the great service!")).toBeNull();
  });
});

describe("learning from the owner", () => {
  it("turns repeated reorders into a note and a same-weekday offer; two no's mute it", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const L = env.s.learning;
    const tz = "America/New_York";
    const mail = { toName: "Jersey Dairy", to: "o@jd.example", subject: "Reorder", body: "Hi Jersey Dairy team,\n\nCould you send 20 pounds of mozzarella?\n\nThanks,\nSam" };
    env.setNow(SAT - 2 * WEEK); L.emailSent(r.business.id, r.user.id, tz, mail);
    env.setNow(SAT - WEEK); L.emailSent(r.business.id, r.user.id, tz, mail);
    env.setNow(SAT);
    const notes = env.s.memory.list(r.business.id, r.user.id).map((m) => m.text);
    expect(notes).toContain("Usually reorders 20 pounds of mozzarella from Jersey Dairy on Saturdays.");
    expect(notes).toContain("Emails Jersey Dairy most often.");
    const [sug] = L.habitSuggestions(r.business.id, r.user.id, tz);
    expect(sug).toMatchObject({ text: "You usually reorder mozzarella on Saturdays. Want me to do that now?", prompt: "Email Jersey Dairy to reorder 20 pounds of mozzarella" });
    L.answered(r.business.id, r.user.id, sug.id, false);
    expect(L.habitSuggestions(r.business.id, r.user.id, tz)).toHaveLength(1);
    L.answered(r.business.id, r.user.id, sug.id, false);
    expect(L.habitSuggestions(r.business.id, r.user.id, tz)).toHaveLength(0);
  });

  it("offers the habit in the greeting, and a yes runs it (drafts the email)", async () => {
    const m = scriptedClient((req) => {
      if (lastToolResults(req.messages)) return text("ok");
      const last = String(req.messages[req.messages.length - 1].content);
      return /reorder 20 pounds of mozzarella/i.test(last)
        ? toolUse({ name: "send_email", input: { to: "Jersey Dairy", subject: "Reorder: 20 lb mozzarella", body: "Hi Jersey Dairy team,\n\nCould you send 20 pounds of mozzarella?" } })
        : text("Hey.");
    });
    const env = await makeEnv({ client: m.client, mailer: new Mailer("o@x.example", async () => ({})) });
    const r = await restaurant(env.s, "Slice Spot");
    env.s.workspace(r.business.id).createCustomer({ name: "Jersey Dairy", phone: null, email: "o@jd.example", notes: null, stage: null, source: "manual" });
    const mail = { toName: "Jersey Dairy", to: "o@jd.example", subject: "Reorder", body: "Could you send 20 pounds of mozzarella?" };
    env.setNow(SAT - 2 * WEEK); env.s.learning.emailSent(r.business.id, r.user.id, "America/New_York", mail);
    env.setNow(SAT - WEEK); env.s.learning.emailSent(r.business.id, r.user.id, "America/New_York", mail);
    env.setNow(SAT);
    const a = new Assistant(env.s);
    const g = a.greet(r.user.id, "Sam Rivera", r.business.id, null);
    expect(g.reply).toMatch(/You usually reorder mozzarella on Saturdays\. Want me to do that now\?$/);
    const yes = await a.chat(r.user.id, "Sam Rivera", r.business.id, g.sessionId, "yeah do it", "voice");
    expect(yes.reply).toMatch(/^Here's the email to Jersey Dairy, about "Reorder: 20 lb mozzarella"\. Want me to send it\?/);
    expect(env.s.learning.habits(r.business.id, r.user.id).answers["reorder:mozzarella:Saturday"]).toEqual({ yes: 1, no: 0 });
  });

  it("builds smart chips from live data: learned habit, orders waiting 15+ min", async () => {
    const { liveSuggestions } = await import("../server/suggestions");
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const mail = { toName: "Jersey Dairy", to: "o@jd.example", subject: "Reorder", body: "Could you send 20 pounds of mozzarella?" };
    env.setNow(SAT - 2 * WEEK); env.s.learning.emailSent(r.business.id, r.user.id, "America/New_York", mail);
    env.setNow(SAT - WEEK); env.s.learning.emailSent(r.business.id, r.user.id, "America/New_York", mail);
    env.setNow(SAT - 20 * 60_000);
    env.s.orders(r.business.id).createOrder({ source: "web", customerName: "Dana", lines: [{ itemId: "pepperoni", size: "large", quantity: 1 }], idempotencyKey: "chip-test-0001-abcdef" });
    env.setNow(SAT);
    const chips = await liveSuggestions(env.s, r.business, r.user.id);
    expect(chips.length).toBeLessThanOrEqual(4);
    expect(chips[0]).toMatchObject({ tone: "learned", text: "Reorder mozzarella (your Saturday habit)", prompt: "Email Jersey Dairy to reorder 20 pounds of mozzarella" });
    expect(chips.find((c) => c.id === "live:waiting")).toMatchObject({ text: "1 order waiting 15+ min", tone: "urgent" });
  });

  it("learns from business data, lists everything, and deletes on request", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const ins = env.s.db.prepare(`INSERT INTO orders (id, business_id, number, idempotency_key, payload_hash, source, customer_name, status, subtotal_cents, tax_cents, total_cents, created_at, access_token)
      VALUES (?, ?, ?, ?, 'h', 'web', ?, 'completed', 2000, 0, 2000, ?, 'tok')`);
    for (let i = 0; i < 12; i++) ins.run(`d${i}`, r.business.id, 900 + i, `key-d${i}-xxxxxxxx`, i % 3 === 0 ? "Maria" : `C${i}`, env.now() - (i + 1) * 3600_000);
    env.s.memory.add(r.business.id, r.user.id, "Prefers short answers.", "preference", "told");
    const items = env.s.learning.list(r.business.id, r.user.id, "America/New_York");
    expect(items.find((i) => i.id === "data:regulars")?.text).toBe("Regulars: Maria (4 orders).");
    expect(items.find((i) => i.id === "data:size")?.text).toMatch(/typical order is about \$20\.00/);
    expect(items.some((i) => i.text === "Prefers short answers.")).toBe(true);
    env.s.learning.remove(r.business.id, r.user.id, "data:regulars");
    env.s.learning.remove(r.business.id, r.user.id, items.find((i) => i.from === "you")!.id);
    const after = env.s.learning.list(r.business.id, r.user.id, "America/New_York");
    expect(after.some((i) => i.id === "data:regulars" || i.from === "you")).toBe(false);
  });
});
