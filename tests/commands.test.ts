// The 20-command suite (server/ai/commandSuite.ts) with a scripted model: each command calls the
// right tools with the right arguments, multi-part commands do every part, outgoing and
// destructive ones wait for a yes, and the results land in the real services.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { Assistant } from "../server/ai/assistant";
import { COMMAND_SUITE, FULL_SUITE } from "../server/ai/commandSuite";
import { TOOLS } from "../shared/platform";
import { Mailer } from "../server/mailer";
import { Caller } from "../server/caller";
import { getSetting } from "../server/db";
import type { Menu } from "../shared/menu";
import { zonedToEpoch } from "../shared/time";

const TOMORROW = "2026-12-05";
const nul = { notes: null };
/** What a well-behaved model calls for each command (the arguments are what the test checks). */
function plan(msg: string): { name: string; input: unknown }[] | null {
  const P: [RegExp, { name: string; input: unknown }[]][] = [
    [/Turn on Appointments/, [{ name: "set_tool_enabled", input: { tool: "Appointments", enabled: true } }, { name: "set_tool_enabled", input: { tool: "Invoices", enabled: true } }]],
    [/calzone for \$14/, [{ name: "add_menu_item", input: { name: "Calzone", kind: "side", price_dollars: 14, size_prices: null, description: null } }, { name: "set_specials", input: { date: "tomorrow", items: ["calzone"], note: null, replace: null } }]],
    [/Raise the calzone/, [{ name: "update_menu_item", input: { item: "calzone", new_name: null, price_dollars: 15, size_prices: null, description: null } }]],
    [/garlic knots/, [{ name: "set_menu_item_available", input: { item: "garlic knots", available: false } }]],
    [/kitchen right now/, [{ name: "kitchen_orders", input: {} }]],
    [/pepperonis for John/, [{ name: "take_order", input: { customer_name: "John", phone: null, items: [{ item: "pepperoni", size: "large", quantity: 2 }], ...nul } }]],
    [/regular order/, [{ name: "schedule_regular_order", input: { customer_name: "Rae", phone: null, items: [{ item: "cheese", size: "large", quantity: 1 }], days: ["Friday"], pickup_time: "6 PM", ...nul } }]],
    [/plumber tomorrow/, [{ name: "create_task", input: { title: "Call the plumber", notes: null, due_date: TOMORROW, due_time: "09:00", priority: "normal" } }]],
    [/high priority/, [{ name: "update_task", input: { task: "plumber", new_title: null, notes: null, due_date: null, due_time: null, priority: "high" } }]],
    [/Delete the plumber/, [{ name: "delete_task", input: { task: "plumber" } }]],
    [/customer named Casey/, [{ name: "create_customer", input: { name: "Casey Lee", phone: "555-010-3333", email: null, notes: null, lead_stage: null } }]],
    [/Book a catering tasting/, [{ name: "create_appointment", input: { customer_name: "Casey Lee", contact: null, service: "Catering tasting", date: TOMORROW, time: "15:00", duration_min: 45, notes: null } }]],
    [/Move Casey/, [{ name: "update_appointment", input: { customer_name: "Casey Lee", date: null, new_date: null, new_time: "16:00", service: null, duration_min: null, notes: null, cancel: false } }]],
    [/Delete Casey/, [{ name: "delete_appointment", input: { customer_name: "Casey Lee", date: null } }]],
    [/Invoice Riverside/, [{ name: "create_invoice", input: { kind: "invoice", customer_name: "Riverside Church", customer_contact: null, items: [{ description: "Large cheese pizza", quantity: 10, unit_price_dollars: 18 }], tax_rate_pct: null, notes: null } }]],
    [/\$42 expense/, [{ name: "add_expense", input: { amount_dollars: 42, vendor: "BoxCo", description: "Pizza boxes", category: "Inventory / Cost of Goods", date: null } }]],
    [/Email Jersey/, [{ name: "send_email", input: { to: "Jersey Dairy", subject: "Mozzarella reorder", body: "Hi, please add 20 lbs of mozzarella to Tuesday's delivery. Thanks!" } }]],
    [/Call Sam/, [{ name: "make_call", input: { to: "Sam Rivera", message: "Hi Sam, this is Slice Spot. The oven repair is at 9 tomorrow.", template: null, order_number: null, late_minutes: null } }]],
    [/social post/, [{ name: "write_marketing", input: { format: "social media posts", goal: "Calzone night this Friday" } }]],
    [/Simulate a week/, [{ name: "simulate_week", input: { days: 7 } }]],
  ];
  return P.find(([re]) => re.test(msg))?.[1] ?? null;
}

describe("20 commands, every tool", () => {
  it("each command calls the right tools with the right arguments and the results are real", async () => {
    const m = scriptedClient((req) => {
      if (!req.tools?.length) return text("Calzone night this Friday! Stuffed, golden, $15.");
      if (lastToolResults(req.messages)) return text("Done.");
      const calls = plan(String(req.messages[req.messages.length - 1].content));
      return calls ? toolUse(...calls) : text("Okay.");
    });
    const sent: { to: string; subject: string }[] = [];
    const dialed: string[] = [];
    const twilio = (async (_u: string, init: RequestInit) => { dialed.push(String(new URLSearchParams(String(init.body)).get("To"))); return new Response(JSON.stringify({ sid: "CA1", status: "queued" }), { status: 201 }); }) as unknown as typeof fetch;
    const env = await makeEnv({ client: m.client, mailer: new Mailer("owner@slicespot.example", async (x) => { sent.push(x); return { messageId: "m1" }; }), caller: new Caller({ sid: "AC1", token: "t", from: "+15550000000" }, twilio) });
    const r = await restaurant(env.s, "Slice Spot");
    const bid = r.business.id;
    env.s.platform.chooseTools(bid, ["expenses", "marketing"], null);
    env.s.db.prepare("UPDATE businesses SET is_demo = 1 WHERE id = ?").run(bid);
    env.s.contacts.create(bid, { name: "Jersey Dairy", kind: "supplier", role: "cheese supplier", email: "orders@jerseydairy.example", phone: "(555) 010-4410" });
    env.s.contacts.create(bid, { name: "Sam Rivera", kind: "staff", role: "Kitchen manager", phone: "(973) 555-0142", email: null });
    const a = new Assistant(env.s);
    let sid: string | null = null;
    const say = async (t: string) => {
      const out = await a.chat(r.user.id, "Sam", bid, sid, t, "voice");
      sid = out.sessionId;
      return out;
    };

    expect(COMMAND_SUITE).toHaveLength(20);
    const called = new Set<string>();
    for (const c of COMMAND_SUITE) {
      const first = await say(c.say);
      const used = [...first.tools];
      if (c.yes) {
        // Nothing outgoing or destructive happens before the yes.
        expect(first.reply, c.say).toMatch(/\?/);
        used.push(...(await say("yes")).tools);
      }
      for (const t of c.tools) expect(used, c.say).toContain(t);
      used.forEach((t) => called.add(t));
    }

    // The results are real.
    const menu = getSetting<Menu>(env.s.db, bid, "menu")!;
    const calzone = menu.items.find((i) => i.name === "Calzone")!;
    expect(calzone.priceCents).toBe(1500);
    expect(getSetting<Record<string, { itemIds: string[] }>>(env.s.db, bid, "specials")![TOMORROW].itemIds).toEqual([calzone.id]);
    expect(menu.items.find((i) => i.id === "garlic_knots")!.available).toBe(false);
    expect(env.s.platform.isEnabled(bid, "appointments") && env.s.platform.isEnabled(bid, "invoices")).toBe(true);
    const ws = env.s.workspace(bid);
    expect(ws.listTasks({ includeDone: true })).toHaveLength(0);
    expect(ws.listCustomers({ q: "Casey Lee" })).toHaveLength(1);
    expect(ws.listAppointments(0, Number.MAX_SAFE_INTEGER).filter((x) => x.customerName === "Casey Lee" && x.startsAt === zonedToEpoch(TOMORROW, "16:00", "America/New_York"))).toHaveLength(0);
    expect(ws.listInvoices().find((x) => x.customerName === "Riverside Church")?.subtotalCents).toBe(18000);
    expect(ws.listExpenses().map((e) => e.amountCents)).toContain(4200);
    expect(env.s.standing.list(bid).map((x) => x.customerName)).toEqual(["Rae"]);
    expect(sent).toMatchObject([{ to: "orders@jerseydairy.example", subject: "Mozzarella reorder" }]);
    expect(dialed).toEqual(["+19735550142"]);
    const orders = (env.s.db.prepare("SELECT COUNT(*) AS n FROM orders WHERE business_id = ?").get(bid) as { n: number }).n;
    expect(orders).toBeGreaterThan(60);
    // Every command's tools ran.
    expect([...called].sort()).toEqual(expect.arrayContaining(COMMAND_SUITE.flatMap((c) => c.tools)));
  }, 60_000);

  it("a multi-part command keeps going in voice mode until every part is done", async () => {
    let round = 0;
    const m = scriptedClient((req) => {
      if (!lastToolResults(req.messages)) { round = 0; return toolUse({ name: "add_menu_item", input: { name: "Calzone", kind: "side", price_dollars: 14, size_prices: null, description: null } }); }
      round++;
      return round === 1 ? toolUse({ name: "set_specials", input: { date: "tomorrow", items: ["calzone"], note: null, replace: null } }) : text("Added the calzone at $14, and it's on tomorrow's specials.");
    });
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const out = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "Add a calzone for $14 and put it on tomorrow's specials", "voice");
    expect(out.tools).toEqual(["add_menu_item", "set_specials"]);
    expect(out.reply).toBe("Added the calzone at $14, and it's on tomorrow's specials.");
  });

  it("a missing price gets one short question, never a guess", async () => {
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text(String((lastToolResults(req.messages)![0] as { error: string }).error)) : toolUse({ name: "add_menu_item", input: { name: "Stromboli", kind: "side", price_dollars: null, size_prices: null, description: null } })));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const out = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "Add a stromboli to the menu", "text");
    expect(out.reply).toBe("What's the price for Stromboli?");
    expect(getSetting<Menu>(env.s.db, r.business.id, "menu")!.items.some((i) => i.name === "Stromboli")).toBe(false);
  });

  it("the full command set (scripts/command-eval.ts) drives every one of Amicable's tools", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    env.s.db.prepare("UPDATE businesses SET is_demo = 1 WHERE id = ?").run(r.business.id);
    env.s.platform.chooseTools(r.business.id, TOOLS.map((t) => t.id), null);
    const covered = new Set(FULL_SUITE.flatMap((c) => c.tools));
    expect(new Assistant(env.s).toolNames(r.business.id).filter((t) => !covered.has(t))).toEqual([]);
  });

  it("finds an appointment by \"Casey Lee's tasting\" (name with 's plus the service)", async () => {
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("Done.") : toolUse({ name: "update_appointment", input: { customer_name: "Casey Lee's tasting", date: null, new_date: null, new_time: "16:00", service: null, duration_min: null, notes: null, cancel: false } })));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    env.s.platform.chooseTools(r.business.id, TOOLS.map((t) => t.id), null);
    const ws = env.s.workspace(r.business.id);
    const start = env.s.clock() + 86_400_000;
    ws.createAppointment({ customerName: "Casey Lee", service: "Catering tasting", startsAt: start, durationMin: 45 });
    await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "Move Casey Lee's tasting to 4 PM", "voice");
    const res = lastToolResults(m.calls[m.calls.length - 1].messages)![0] as { ok: boolean; error?: string };
    expect(res.error).toBeUndefined();
    expect(res.ok).toBe(true);
  });

  it("the quick weather answer is only for today: other days and other requests go to the model", async () => {
    const m = scriptedClient(() => text("ok"));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const a = new Assistant(env.s);
    for (const say of ["What's the weather tomorrow?", "How busy will we be Friday night?", "Rename the cooler temperature log to Cooler log", "How busy is the kitchen right now?", "What should I prep before the dinner rush tonight?"]) {
      const before = m.calls.length;
      await a.chat(r.user.id, "Sam", r.business.id, null, say, "voice");
      expect(m.calls.length, say).toBeGreaterThan(before);
    }
  });
});
