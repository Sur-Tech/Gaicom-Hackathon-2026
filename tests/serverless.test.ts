// Serverless hosting (Vercel): each instance has its own database, so with SESSION_SECRET set a
// sign-in is a signed cookie that any instance can check without a sessions row.
import { afterEach, describe, expect, it } from "vitest";
import { makeEnv, restaurant } from "./helpers";

afterEach(() => { delete process.env.SESSION_SECRET; });

describe("a call or chat continues on another instance", () => {
  it("picks the conversation up from the transcript the page sends, instead of hanging up", async () => {
    const { CustomerAgent } = await import("../server/ai/customerAgent");
    const { scriptedClient, text } = await import("./helpers");
    const seen: string[] = [];
    const m = scriptedClient((req) => { seen.push(JSON.stringify(req.messages)); return text("Sure, one large pepperoni. Anything else?"); });
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const first = new CustomerAgent(env.s);
    const call = first.start(r.business.id, "phone", "(555) 010-7799");
    const other = new CustomerAgent(env.s); // another instance: never saw this call
    await expect(other.turn(call.sessionId, r.business.id, "That's all")).rejects.toThrow(/has ended/);
    const out = await other.turn(call.sessionId, r.business.id, "That's all", {
      channel: "phone", callerNumber: "(555) 010-7799",
      history: [{ role: "agent", text: call.greeting }, { role: "caller", text: "One large pepperoni please, I'm Riley." }, { role: "agent", text: "One large pepperoni for Riley. Anything else?" }],
    });
    expect(out.reply).toMatch(/pepperoni/);
    expect(seen.at(-1)).toContain("One large pepperoni please, I'm Riley.");
    expect(seen.at(-1)).toContain("Caller: That's all");
  });
});

describe("the owner's Amicable conversation continues on another instance", () => {
  const order = { name: "take_order", input: { customer_name: "John", phone: null, items: [{ item: "pepperonis", size: "large", quantity: 2 }], notes: null } };

  it("a yes that reaches a different instance places the order it confirms, using the snapshot the page sent back", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    const { Assistant } = await import("../server/ai/assistant");
    const { scriptedClient, text, toolUse, lastToolResults } = await import("./helpers");
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("Done.") : toolUse(order)));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const first = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "Take an order for 2 large pepperonis for John", "voice");
    expect(first.reply).toMatch(/Should I send it to the kitchen\?$/);
    const other = new Assistant(env.s); // never saw this conversation
    const yes = await other.chat(r.user.id, "Sam", r.business.id, first.sessionId, "yes", "voice", first.carry);
    expect(yes.reply).toMatch(/^Done\. Order \d+ for John is in the kitchen, ready around /);
    expect(yes.sessionId).toBe(first.sessionId);
    expect(env.s.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 1 });
  });

  it("a changed snapshot, or someone else's, is ignored: nothing runs without a fresh yes", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    const { Assistant } = await import("../server/ai/assistant");
    const { scriptedClient, text, toolUse, lastToolResults } = await import("./helpers");
    const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("Done.") : toolUse(order)));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    const first = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "Take an order for 2 large pepperonis for John", "voice");
    const [payload, sig] = first.carry.split(".");
    const changed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    changed.p[0].input.items[0].quantity = 20;
    const tampered = `${Buffer.from(JSON.stringify(changed)).toString("base64url")}.${sig}`;
    const again = await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, first.sessionId, "yes", "voice", tampered);
    expect(again.reply).toMatch(/Should I send it to the kitchen\?$/);
    const r2 = await restaurant(env.s, "Other Spot");
    const stranger = await new Assistant(env.s).chat(r2.user.id, "Kim", r2.business.id, first.sessionId, "yes", "voice", first.carry);
    expect(stranger.reply).toMatch(/Should I send it to the kitchen\?$/);
    expect(env.s.db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 0 });
  });
});

describe("the owner's notes and preferences travel with the page (localStorage)", () => {
  it("an instance without them adds the missing notes and takes the preferences; someone else's copy is ignored", async () => {
    const { Assistant } = await import("../server/ai/assistant");
    const { getPrefs, setPrefs } = await import("../server/ai/prefs");
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const [bid, uid] = [r.business.id, r.user.id];
    env.s.memory.add(bid, uid, "Likes replies short and to the point", "style", "told");
    env.s.memory.add(bid, uid, "Reorders mozzarella from Jersey Dairy on Saturdays", "fact");
    setPrefs(env.s.db, bid, { callMe: "Chef", tone: "playful" });
    const a = new Assistant(env.s);
    const copy = a.personalOf(bid, uid); // what the page keeps
    expect(copy.memories).toHaveLength(2);

    // Another instance: same accounts, but it never saw these notes or preferences.
    env.s.memory.clear(bid, uid);
    env.s.db.prepare("DELETE FROM business_settings WHERE business_id = ? AND key = 'amicable_prefs'").run(bid);
    a.adopt(bid, "someone-else", copy);
    expect(env.s.memory.list(bid, uid)).toHaveLength(0);
    a.adopt(bid, uid, copy);
    a.adopt(bid, uid, copy); // twice changes nothing
    expect(env.s.memory.list(bid, uid).map((m) => [m.text, m.source]).sort()).toEqual([
      ["Likes replies short and to the point", "told"],
      ["Reorders mozzarella from Jersey Dairy on Saturdays", "learned"],
    ]);
    expect(getPrefs(env.s.db, bid)).toMatchObject({ callMe: "Chef", tone: "playful" });

    // Preferences this instance already has are not overwritten by an older copy.
    setPrefs(env.s.db, bid, { callMe: "Sam" });
    a.adopt(bid, uid, copy);
    expect(getPrefs(env.s.db, bid).callMe).toBe("Sam");
  });
});

describe("signed session cookies (SESSION_SECRET)", () => {
  it("any instance with the same secret and user accepts the cookie; tampering or expiry is refused", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const token = env.s.auth.createSession(r.user.id);
    expect(token.startsWith("v1.")).toBe(true);
    expect(env.s.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 }); // nothing stored
    expect(env.s.auth.userForToken(token)?.id).toBe(r.user.id);
    const [v, payload, sig] = token.split(".");
    const forged = Buffer.from(JSON.stringify({ u: r.user.id, e: env.now() + 10 ** 12 })).toString("base64url");
    expect(env.s.auth.userForToken(`${v}.${forged}.${sig}`)).toBeNull();
    expect(env.s.auth.userForToken(`${v}.${payload}.${sig.slice(0, -2)}xx`)).toBeNull();
    process.env.SESSION_SECRET = "a-different-secret-0123456789";
    expect(env.s.auth.userForToken(token)).toBeNull();
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    env.setNow(env.now() + 15 * 86_400_000);
    expect(env.s.auth.userForToken(token)).toBeNull(); // expired after 14 days
  });

  it("a password reset signs out signed cookies made before it, and the remember-me choice sets the length", async () => {
    process.env.SESSION_SECRET = "test-secret-0123456789abcdef";
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const before = env.s.auth.createSession(r.user.id);
    const short = env.s.auth.createSession(r.user.id, { remember: false });
    const claims = (t: string) => JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString("utf8")) as { e: number };
    expect(claims(short).e).toBeLessThan(claims(before).e);
    env.advance(60_000);
    const reset = env.s.auth.requestReset(r.user.email)!;
    await env.s.auth.resetPassword(reset.token, "a-brand-new-password-2026");
    expect(env.s.auth.userForToken(before)).toBeNull();
    env.advance(1000);
    expect(env.s.auth.userForToken(env.s.auth.createSession(r.user.id))?.id).toBe(r.user.id);
  });

  it("without SESSION_SECRET, sessions stay database rows (local server)", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const token = env.s.auth.createSession(r.user.id);
    expect(token.startsWith("v1.")).toBe(false);
    expect(env.s.auth.userForToken(token)?.id).toBe(r.user.id);
    expect(env.s.auth.userForToken("v1.abc.def")).toBeNull();
  });
});
