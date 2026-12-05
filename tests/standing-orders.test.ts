// Regular (repeating) pickup orders: set up by voice with a yes, placed on their own 30 minutes
// before each pickup, once per pickup day, and stoppable. Also: emailing someone who is only a
// customer (not a saved contact) still finds their address.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { Assistant } from "../server/ai/assistant";
import { DAY_NAMES, parseClock, parseDays } from "../server/restaurant/standing";
import { addDays, weekdayOf, zonedToEpoch } from "../shared/time";
import { Mailer } from "../server/mailer";

const TZ = "America/New_York";
// A date to work from, and its weekday's name.
const D = "2026-12-11";
const DAY = DAY_NAMES[weekdayOf(D)];
const at = (date: string, hhmm: string) => zonedToEpoch(date, hhmm, TZ);

async function setup(plan: (t: string) => { name: string; input: unknown } | null) {
  const m = scriptedClient((req) => {
    if (lastToolResults(req.messages)) return text("ok");
    const call = plan(String(req.messages[req.messages.length - 1].content));
    return call ? toolUse(call) : text("Okay.");
  });
  const env = await makeEnv({ client: m.client });
  const r = await restaurant(env.s, "Slice Spot");
  const a = new Assistant(env.s);
  let sid: string | null = null;
  const say = async (t: string) => {
    const out = await a.chat(r.user.id, "Sam", r.business.id, sid, t, "voice");
    sid = out.sessionId;
    return out;
  };
  const orders = () => env.s.db.prepare("SELECT customer_name, notes FROM orders WHERE business_id = ? ORDER BY created_at").all(r.business.id) as { customer_name: string; notes: string | null }[];
  return { ...env, ...r, say, orders };
}

const JOHN = { name: "schedule_regular_order", input: { customer_name: "John", phone: null, items: [{ item: "pepperonis", size: "large", quantity: 2 }], days: [DAY], pickup_time: "6 PM", notes: null } };

describe("regular pickup orders", () => {
  it("parses days and times the way people say them", () => {
    expect(parseClock("6 PM")).toBe("18:00");
    expect(parseClock("6:30pm")).toBe("18:30");
    expect(parseClock("12 am")).toBe("00:00");
    expect(parseClock("18:00")).toBe("18:00");
    expect(parseClock("noonish")).toBeNull();
    expect(parseDays(["Friday"])).toEqual([4]);
    expect(parseDays(["mon", "Wednesday"])).toEqual([0, 2]);
    expect(parseDays(["weekdays"])).toEqual([0, 1, 2, 3, 4]);
    expect(parseDays(["every day"])).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("is set up only after yes, then places itself 30 minutes before each pickup, once a day", async () => {
    const env = await setup((t) => (/every/i.test(t) ? JOHN : null));
    env.setNow(at(D, "12:00"));
    const ask = await env.say(`John picks up 2 large pepperonis every ${DAY} at 6`);
    expect(ask.reply).toMatch(new RegExp(`^I'll set up 2 .*Pepperoni.* for John, every ${DAY} at 6:00 PM \\(\\$\\d+\\.\\d\\d with tax each time\\)\\. .*Should I set it up\\?$`));
    expect(env.s.standing.list(env.business.id)).toHaveLength(0);

    const yes = await env.say("yes");
    expect(yes.reply).toMatch(new RegExp(`^Done\\. 2 .*Pepperoni.* for John, every ${DAY} at 6:00 PM .*The first one goes to the kitchen before pickup on`));
    expect(yes.actions.filter((x) => x.kind === "order")).toMatchObject([{ label: `Regular order for John, every ${DAY} at 6:00 PM` }]);
    expect(env.s.standing.list(env.business.id)).toHaveLength(1);
    expect(env.orders()).toHaveLength(0);

    env.setNow(at(D, "17:29"));
    env.s.tickKitchens();
    expect(env.orders()).toHaveLength(0);
    env.setNow(at(D, "17:31"));
    env.s.tickKitchens();
    env.s.tickKitchens();
    expect(env.orders()).toEqual([{ customer_name: "John", notes: "Regular order, pickup 6:00 PM" }]);
    // The day after (not a pickup day): nothing. A week later: the next one.
    env.setNow(at(addDays(D, 1), "17:40"));
    env.s.tickKitchens();
    expect(env.orders()).toHaveLength(1);
    env.setNow(at(addDays(D, 7), "17:40"));
    env.s.tickKitchens();
    expect(env.orders()).toHaveLength(2);
    const act = env.s.db.prepare("SELECT summary FROM activity WHERE business_id = ? AND summary LIKE 'Placed the regular order%'").all(env.business.id);
    expect(act).toHaveLength(2);
  });

  it("set up after today's pickup time: starts next week, not late today", async () => {
    const env = await setup((t) => (/every/i.test(t) ? JOHN : null));
    env.setNow(at(D, "18:10"));
    await env.say(`John picks up 2 large pepperonis every ${DAY} at 6`);
    await env.say("yes");
    env.s.tickKitchens();
    expect(env.orders()).toHaveLength(0);
    env.setNow(at(addDays(D, 7), "17:45"));
    env.s.tickKitchens();
    expect(env.orders()).toHaveLength(1);
  });

  it("set up just before pickup: goes to the kitchen right away", async () => {
    const env = await setup((t) => (/every/i.test(t) ? JOHN : null));
    env.setNow(at(D, "17:45"));
    await env.say(`John picks up 2 large pepperonis every ${DAY} at 6`);
    const yes = await env.say("yes");
    expect(yes.reply).toMatch(/is already in the kitchen\.$/);
    expect(env.orders()).toHaveLength(1);
  });

  it("is placed by any request for the business (no always-on process needed)", async () => {
    const env = await setup((t) => (/every/i.test(t) ? JOHN : null));
    env.setNow(at(D, "09:00"));
    await env.say(`John picks up 2 large pepperonis every ${DAY} at 6`);
    await env.say("yes");
    env.setNow(at(D, "17:40"));
    const login = await env.app.inject({ method: "POST", url: "/api/auth/login", payload: { email: "slicespot@test.example", password: "password123" } });
    const cookie = String(login.headers["set-cookie"]).split(";")[0];
    const res = await env.app.inject({ method: "GET", url: `/api/b/${env.business.id}/kitchen/board`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(env.orders()).toHaveLength(1);
  });

  it("lists and stops a regular order (stopping needs yes)", async () => {
    const env = await setup((t) => (/every/i.test(t) ? JOHN : /stop/i.test(t) ? { name: "cancel_regular_order", input: { customer_name: "john" } } : null));
    env.setNow(at(D, "09:00"));
    await env.say(`John picks up 2 large pepperonis every ${DAY} at 6`);
    await env.say("yes");
    const ask = await env.say("stop John's regular order");
    expect(ask.reply).toMatch(/^Stop the regular order: 2 .*Pepperoni.* for John, every .* Should I stop it\?$/);
    expect(env.s.standing.list(env.business.id)).toHaveLength(1);
    const yes = await env.say("yes");
    expect(yes.reply).toMatch(/^Done, I stopped the regular order/);
    expect(env.s.standing.list(env.business.id)).toHaveLength(0);
    env.setNow(at(D, "17:40"));
    env.s.tickKitchens();
    expect(env.orders()).toHaveLength(0);
  });
});

describe("contacts fallback", () => {
  it("list_contacts also finds a customer with an email when no contact matches", async () => {
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text(JSON.stringify(lastToolResults(req.messages))) : toolUse({ name: "list_contacts", input: { kind: null, query: "Jersey Dairy" } })));
    const env = await makeEnv({ client: m.client, mailer: new Mailer(null, null) });
    const r = await restaurant(env.s, "Slice Spot");
    env.s.workspace(r.business.id).createCustomer({ name: "Jersey Dairy", phone: null, email: "orders@jerseydairy.example", notes: "Supplier", stage: null, source: "manual" });
    const out = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "what's Jersey Dairy's email", "text");
    expect(out.reply).toContain("orders@jerseydairy.example");
    expect(out.reply).toContain("\"kind\":\"customer\"");
  });
});
