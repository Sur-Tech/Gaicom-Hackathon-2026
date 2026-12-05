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

  it("without SESSION_SECRET, sessions stay database rows (local server)", async () => {
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    const token = env.s.auth.createSession(r.user.id);
    expect(token.startsWith("v1.")).toBe(false);
    expect(env.s.auth.userForToken(token)?.id).toBe(r.user.id);
    expect(env.s.auth.userForToken("v1.abc.def")).toBeNull();
  });
});
