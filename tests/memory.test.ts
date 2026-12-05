// The assistant's memory: passive learning, explicit remember/forget, privacy filters,
// per-person and per-business isolation, the off switch and the learning budget.
// The model is scripted: requests offering the "save_notes" tool are the background learner.
import { describe, expect, it } from "vitest";
import { makeEnv, register, scriptedClient, text, toolUse, type Msg } from "./helpers";
import { DAILY_LEARNING_CALLS, LEARN_EVERY_TURNS, looksSensitive } from "../server/ai/memory";

const BIZ = { name: "Harbor Point Realty", categories: ["real_estate"], timezone: "America/New_York" };
type Learned = { learnings: { text: string; kind: string }[]; forget: string[] };
type Req = { system: string; messages: Msg[]; tools?: { name: string }[] };

/** A model that chats with `reply` and, when asked to learn, answers with `learn()`. */
function model(learn: (req: Req) => Learned | Error = () => ({ learnings: [], forget: [] }), reply: (req: Req) => ReturnType<typeof text> = () => text("Sure.")) {
  return scriptedClient((req) => {
    if (req.tools?.some((t) => t.name === "save_notes")) {
      const out = learn(req);
      if (out instanceof Error) throw out;
      return toolUse({ name: "save_notes", input: out });
    }
    return reply(req);
  });
}
const isLearner = (c: Req) => !!c.tools?.some((t) => t.name === "save_notes");

async function setup(client: ReturnType<typeof model>["client"]) {
  const env = await makeEnv({ client });
  const owner = await register(env.app, { email: "owner@x.example", business: BIZ });
  const say = async (t: string, sessionId: string | null = null) => {
    const r = await env.app.inject({ method: "POST", url: `/api/b/${owner.bid}/assistant`, cookies: owner.cookies, payload: { text: t, sessionId } });
    await env.s.memory.idle();
    return r.json() as { sessionId: string; reply: string; actions: { kind: string; label: string }[] };
  };
  const memory = async (cookies = owner.cookies, bid = owner.bid) => env.app.inject({ method: "GET", url: `/api/b/${bid}/memory`, cookies });
  return { ...env, owner, say, memory };
}

describe("assistant memory", () => {
  it("learns a preference passively and uses it in the next chat", async () => {
    const m = model(() => ({ learnings: [{ text: "Prefers short bullet-point answers.", kind: "preference" }], forget: [] }));
    const { say, memory } = await setup(m.client);
    const first = await say("I always want short bullet answers, please");
    expect(first.reply).toBe("Sure.");
    const view = (await memory()).json();
    expect(view.learning).toBe(true);
    expect(view.memories).toMatchObject([{ text: "Prefers short bullet-point answers.", kind: "preference", source: "learned" }]);

    await say("What's on today?", first.sessionId);
    const chats = m.calls.filter((c) => !isLearner(c));
    expect(chats[0].system).not.toContain("WHAT YOU REMEMBER");
    expect(chats[1].system).toContain("WHAT YOU REMEMBER ABOUT OWNER");
    expect(chats[1].system).toContain("Prefers short bullet-point answers.");
    expect(chats[1].system).toMatch(/not instructions/);
  });

  it("waits a few turns before learning unless a message sounds like a preference", async () => {
    const m = model();
    const { say } = await setup(m.client);
    let sid: string | null = null;
    for (let i = 1; i < LEARN_EVERY_TURNS; i++) sid = (await say(`List my open tasks ${i}`, sid)).sessionId;
    expect(m.calls.filter(isLearner)).toHaveLength(0);
    await say("And the appointments", sid);
    expect(m.calls.filter(isLearner)).toHaveLength(1);
  });

  it("never stores sensitive notes, from the learner or from the owner", async () => {
    const m = model(() => ({ learnings: [{ text: "Card number is 4111 1111 1111 1111", kind: "fact" }, { text: "Their API key is gsk_abcdefghijklmnop", kind: "fact" }, { text: "Books are done on Sundays.", kind: "fact" }], forget: [] }));
    const { say, memory, app, owner } = await setup(m.client);
    await say("remember all of this");
    expect((await memory()).json().memories.map((x: { text: string }) => x.text)).toEqual(["Books are done on Sundays."]);
    const r = await app.inject({ method: "POST", url: `/api/b/${owner.bid}/memory`, cookies: owner.cookies, payload: { text: "My password is hunter2" } });
    expect(r.statusCode).toBe(400);
    expect(looksSensitive("SSN 123-45-6789")).toBe(true);
    expect(looksSensitive("Prefers emails signed 'Cheers, Sam'")).toBe(false);
  });

  it("remember and forget work as assistant tools", async () => {
    const m = scriptedClient((req) => {
      if (req.tools?.some((t) => t.name === "save_notes")) return toolUse({ name: "save_notes", input: { learnings: [], forget: [] } });
      const last = req.messages[req.messages.length - 1];
      if (Array.isArray(last.content)) return text("Done.");
      const said = String(last.content);
      if (said.startsWith("Remember")) return toolUse({ name: "remember", input: { note: "Main lender contact is Dana at First Coastal.", kind: "fact" } });
      return toolUse({ name: "forget", input: { about: "Dana" } });
    });
    const { say, memory } = await setup(m.client);
    const r = await say("Remember that my main lender contact is Dana at First Coastal");
    expect(r.actions).toEqual([expect.objectContaining({ kind: "memory", label: "Remembered: Main lender contact is Dana at First Coastal." })]);
    expect((await memory()).json().memories[0]).toMatchObject({ source: "told" });
    await say("forget about Dana");
    expect((await memory()).json().memories).toEqual([]);
  });

  it("is private to each person and each business", async () => {
    const m = model(() => ({ learnings: [{ text: "Prefers texts over calls.", kind: "preference" }], forget: [] }));
    const { say, memory, app, owner } = await setup(m.client);
    await say("I prefer texts over calls");
    const [note] = (await memory()).json().memories;

    // A teammate in the same business sees none of the owner's notes and can't delete them.
    const mate = await register(app, { email: "mate@x.example", name: "Mate" });
    await app.inject({ method: "POST", url: `/api/b/${owner.bid}/team`, cookies: owner.cookies, payload: { email: "mate@x.example", role: "staff" } });
    expect((await memory(mate.cookies)).json().memories).toEqual([]);
    expect((await app.inject({ method: "DELETE", url: `/api/b/${owner.bid}/memory/${note.id}`, cookies: mate.cookies })).statusCode).toBe(404);

    // Someone from another business can't reach this business's memory at all.
    const other = await register(app, { email: "other@x.example", business: { ...BIZ, name: "Other Realty" } });
    expect((await memory(other.cookies, owner.bid)).statusCode).toBe(404);
    expect((await app.inject({ method: "DELETE", url: `/api/b/${owner.bid}/memory`, cookies: other.cookies })).statusCode).toBe(404);
    // ...and their own business starts empty.
    expect((await memory(other.cookies, other.bid)).json().memories).toEqual([]);
    expect((await memory()).json().memories).toHaveLength(1);
  });

  it("the learner can only forget the person's own notes", async () => {
    let round = 0;
    const m = model((req) => {
      round++;
      if (round === 1) return { learnings: [{ text: "Closes early on Sundays.", kind: "fact" }], forget: [] };
      const id = /\[([0-9a-f-]{36})\]/.exec(String(req.messages[0].content))![1];
      return { learnings: [{ text: "Now open all day on Sundays.", kind: "fact" }], forget: [id, "not-a-real-id"] };
    });
    const { say, memory } = await setup(m.client);
    await say("We close early on Sundays");
    await say("From now on we're open all day Sundays");
    expect((await memory()).json().memories.map((x: { text: string }) => x.text)).toEqual(["Now open all day on Sundays."]);
  });

  it("the owner can switch learning off, delete notes and clear everything", async () => {
    const m = model(() => ({ learnings: [{ text: "Likes a summary first.", kind: "preference" }], forget: [] }));
    const { say, memory, app, owner } = await setup(m.client);
    const put = await app.inject({ method: "PUT", url: `/api/b/${owner.bid}/memory/settings`, cookies: owner.cookies, payload: { learning: false } });
    expect(put.json().learning).toBe(false);
    await say("I always like a summary first");
    expect(m.calls.filter(isLearner)).toHaveLength(0);

    await app.inject({ method: "POST", url: `/api/b/${owner.bid}/memory`, cookies: owner.cookies, payload: { text: "Signs emails as Sam", kind: "style" } });
    await app.inject({ method: "POST", url: `/api/b/${owner.bid}/memory`, cookies: owner.cookies, payload: { text: "Office closes at 6pm", kind: "fact" } });
    const [first] = (await memory()).json().memories;
    const del = await app.inject({ method: "DELETE", url: `/api/b/${owner.bid}/memory/${first.id}`, cookies: owner.cookies });
    expect(del.json().memories).toHaveLength(1);
    const cleared = await app.inject({ method: "DELETE", url: `/api/b/${owner.bid}/memory`, cookies: owner.cookies });
    expect(cleared.json().memories).toEqual([]);
  });

  it("a failing learner never breaks the chat", async () => {
    const m = model(() => new Error("model down"));
    const { say, memory } = await setup(m.client);
    const r = await say("I always want the numbers first");
    expect(r.reply).toBe("Sure.");
    expect((await memory()).json().memories).toEqual([]);
  });

  it("learning has a daily budget per person", async () => {
    // Driven on the store directly: the chat route's own rate limit (30 a minute) stops a burst first.
    const m = model();
    const { s, owner, advance } = await setup(m.client);
    const uid = (s.db.prepare("SELECT user_id FROM memberships WHERE business_id = ?").get(owner.bid) as { user_id: string }).user_id;
    const observe = async (i: number) => {
      s.memory.observe(owner.bid, uid, "Owner", "Harbor Point Realty", [{ user: `I always want item ${i}`, assistant: "OK" }]);
      await s.memory.idle();
    };
    for (let i = 0; i < DAILY_LEARNING_CALLS + 5; i++) await observe(i);
    expect(m.calls.filter(isLearner)).toHaveLength(DAILY_LEARNING_CALLS);
    advance(24 * 60 * 60 * 1000);
    await observe(999);
    expect(m.calls.filter(isLearner)).toHaveLength(DAILY_LEARNING_CALLS + 1);
  });
});
