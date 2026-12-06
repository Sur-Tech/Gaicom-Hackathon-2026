// Amicable's turn lifecycle and calendar: the hello is said once per conversation, a newer
// message replaces one still running (no "still working" dead end), spoken turns have a time
// budget so they never hit the host's limit, AI failures say what went wrong, and the owner can
// book, find and move meetings on days the business is closed.
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeEnv, register, scriptedClient, text, toolUse, lastToolResults, type Msg } from "./helpers";
import { Assistant, VOICE_BUDGET_MS, VOICE_CALL_MS, outsideHours, voiceSpeed } from "../server/ai/assistant";
import { AI, AIAbortedError, AIRateLimitError, AITimeoutError, GeminiClient, GroqClient, callBudget, outOfTime, type ModelClient, type ModelRequest } from "../server/ai/client";
import { DEFAULT_HOURS } from "../shared/platform";
import { zonedToEpoch } from "../shared/time";

afterEach(() => vi.unstubAllGlobals());

/** A restaurant registered over HTTP (so the Appointments API can be read like the page does), with an Amicable on the same services. */
async function setup(client: ModelClient) {
  const env = await makeEnv({ client });
  const r = await register(env.app, { email: "sam@slice.example", name: "Sam Rivera", business: { name: "Slice Spot", categories: ["restaurant"], timezone: "America/New_York" } });
  env.s.platform.enableTool(r.bid, "appointments");
  const me = (await env.app.inject({ method: "GET", url: "/api/auth/me", cookies: r.cookies })).json() as { user: { id: string } };
  return { ...env, ...r, userId: me.user.id, amicable: new Assistant(env.s) };
}

describe("the spoken hello", () => {
  it("is said once per conversation, however often the panel opens", async () => {
    const m = scriptedClient(() => text("Sure."));
    const { amicable, userId, bid } = await setup(m.client);
    const first = amicable.greet(userId, "Sam Rivera", bid, null);
    expect(first.reply).toMatch(/^Hey Sam\./);
    const again = amicable.greet(userId, "Sam Rivera", bid, first.sessionId, first.carry);
    expect(again).toMatchObject({ sessionId: first.sessionId, reply: "", already: true });
    // The model sees one hello in the history, and is told not to say another.
    await amicable.chat(userId, "Sam Rivera", bid, first.sessionId, "How are sales?", "voice", again.carry);
    const sent = m.calls[0].messages.filter((x) => x.role === "assistant" && String(x.content).startsWith("Hey Sam"));
    expect(sent).toHaveLength(1);
    expect(m.calls[0].system).toContain("Never greet the owner again");
  });

  it("isn't said again on another server copy that picks the conversation up", async () => {
    const { amicable, userId, bid, s } = await setup(scriptedClient(() => text("Sure.")).client);
    const g = amicable.greet(userId, "Sam Rivera", bid, null);
    const otherCopy = new Assistant(s);
    expect(otherCopy.greet(userId, "Sam Rivera", bid, g.sessionId, g.carry)).toMatchObject({ reply: "", already: true });
  });

  it("isn't said in a conversation that already started", async () => {
    const { amicable, userId, bid } = await setup(scriptedClient(() => text("Sure.")).client);
    const out = await amicable.chat(userId, "Sam Rivera", bid, null, "What's on today?", "voice");
    expect(amicable.greet(userId, "Sam Rivera", bid, out.sessionId, out.carry)).toMatchObject({ reply: "", already: true });
  });
});

describe("one turn at a time", () => {
  /** A model that hangs on "first" until it's cancelled, and answers anything else right away. */
  function hangingModel() {
    let started!: () => void;
    const firstStarted = new Promise<void>((r) => { started = r; });
    const client: ModelClient = {
      async create(req: ModelRequest) {
        const last = req.messages[req.messages.length - 1];
        if (last.content === "first") {
          started();
          return new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
        }
        return { content: [{ type: "text", text: "Here's the second answer." }], stop_reason: "end_turn" };
      },
    };
    return { client, firstStarted };
  }

  it("a newer message replaces the one still running instead of failing with 'still working'", async () => {
    const h = hangingModel();
    const { amicable, userId, bid } = await setup(h.client);
    const g = amicable.greet(userId, "Sam Rivera", bid, null);
    const first = amicable.chat(userId, "Sam Rivera", bid, g.sessionId, "first", "voice", g.carry);
    const firstDone = first.then(() => "answered", (e) => e);
    await h.firstStarted;
    const second = await amicable.chat(userId, "Sam Rivera", bid, g.sessionId, "second", "voice", g.carry);
    expect(second.reply).toBe("Here's the second answer.");
    expect(await firstDone).toBeInstanceOf(AIAbortedError);
  });

  it("stops working when the page hangs up", async () => {
    const h = hangingModel();
    const { amicable, userId, bid } = await setup(h.client);
    const gone = new AbortController();
    const turn = amicable.chat(userId, "Sam Rivera", bid, null, "first", "voice", null, undefined, gone.signal).catch((e) => e);
    await h.firstStarted;
    gone.abort();
    expect(await turn).toBeInstanceOf(AIAbortedError);
  });
});

describe("spoken turns are quick or fail fast", () => {
  it("each voice model call is capped, and the whole turn has a deadline inside the host's 60 s limit", async () => {
    const m = scriptedClient(() => text("All good."));
    const { amicable, userId, bid } = await setup(m.client);
    const before = Date.now();
    await amicable.chat(userId, "Sam Rivera", bid, null, "How's it going?", "voice");
    const req = m.calls[0] as unknown as ModelRequest;
    expect(req.timeoutMs).toBe(VOICE_CALL_MS);
    expect(req.deadline! - before).toBeLessThanOrEqual(VOICE_BUDGET_MS + 1000);
    expect(VOICE_BUDGET_MS + VOICE_CALL_MS).toBeLessThan(60_000);
    await amicable.chat(userId, "Sam Rivera", bid, null, "Write me a long report", "text");
    expect((m.calls[1] as unknown as ModelRequest).deadline).toBeUndefined();
  });

  it("no new model is tried once the time is used up", () => {
    expect(callBudget({ timeoutMs: 12_000, deadline: 1_000_000 + 5_000 }, 25_000, 1_000_000)).toBe(5_000);
    expect(callBudget({}, 25_000, 0)).toBe(25_000);
    expect(outOfTime({ deadline: 1_000_000 + 1_000 }, 1_000_000)).toBe(true);
    expect(outOfTime({ deadline: 1_000_000 + 9_000 }, 1_000_000)).toBe(false);
    const gone = new AbortController();
    gone.abort();
    expect(outOfTime({ signal: gone.signal })).toBe(true);
  });

  it("voice uses the main model unless AMICABLE_VOICE_MODEL says otherwise", () => {
    expect(voiceSpeed("What's in the kitchen?")).toBe("smart");
    expect(voiceSpeed("What's in the kitchen?", "auto")).toBe("fast");
    expect(voiceSpeed("Book Casey on Sunday at 3 and email her the details", "auto")).toBe("smart");
  });

  it("if the quick model fails in any way (a name or setting the provider rejects), the main model answers", async () => {
    const tried: string[] = [];
    const ok = (text: string) => ({ choices: [{ finish_reason: "stop", message: { content: text } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { model: string; stream?: boolean };
      tried.push(body.model);
      if (body.model === "quick-model") return new Response(JSON.stringify([{ error: { code: 400, message: "Unsupported reasoning_effort" } }]), { status: 400 });
      if (body.stream) return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Four listings." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { status: 200 });
      return new Response(JSON.stringify(ok("Four listings.")), { status: 200 });
    });
    const gemini = new GeminiClient("key", "main-model", "backup-model", 25_000, [], "quick-model");
    const req = { system: "s", messages: [{ role: "user" as const, content: "How many listings?" }], max_tokens: 100, speed: "fast" as const };
    expect((await gemini.create(req)).content).toEqual([{ type: "text", text: "Four listings." }]);
    expect(tried).toEqual(["quick-model", "main-model"]);
    tried.length = 0;
    let streamed = "";
    await gemini.stream(req, (d) => { streamed += d; });
    expect(streamed).toBe("Four listings.");
    expect(tried).toEqual(["quick-model", "main-model"]);
  });

  it("says whether the AI was rate-limited or too slow, instead of one catch-all error", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ error: { message: "Rate limit reached" } }), { status: 429 }));
    const limited = new AI({ client: new GroqClient("key", "a", "b"), db: null });
    await expect(limited.create("b1", "assistant", { system: "s", messages: [{ role: "user", content: "hi" }] })).rejects.toBeInstanceOf(AIRateLimitError);
    const slow = new AI({ client: { create: async () => { throw new DOMException("The operation timed out.", "TimeoutError"); } }, db: null });
    const err = await slow.create("b1", "assistant", { system: "s", messages: [{ role: "user", content: "hi" }] }).catch((e) => e);
    expect(err).toBeInstanceOf(AITimeoutError);
    expect(err.status).toBe(504);
  });
});

describe("booking on closed days", () => {
  it("knows a day off and after-hours times, as a note only", () => {
    expect(outsideHours(DEFAULT_HOURS, "2026-12-06", "10:30", 60)).toBe("closed"); // a Sunday
    expect(outsideHours(DEFAULT_HOURS, "2026-12-07", "08:00", 60)).toBe("outside");
    expect(outsideHours(DEFAULT_HOURS, "2026-12-07", "16:30", 60)).toBe("outside");
    expect(outsideHours(DEFAULT_HOURS, "2026-12-07", "10:30", 60)).toBeNull();
  });

  it("books a meeting on a closed day, shows it on the Appointments page, then finds and moves it", async () => {
    // The owner's words decide the tool call; after a tool runs, the model reads the result back.
    const plan: Record<string, { name: string; input: unknown }> = {
      book: { name: "create_appointment", input: { customer_name: "Edwin Zheng", contact: null, service: "Edwin Foot Washing", date: "2026-12-06", time: "10:30", duration_min: 60, notes: null } },
      move: { name: "update_appointment", input: { customer_name: "Edwin", date: "2026-12-06", new_date: "2026-12-05", new_time: "14:00", service: null, duration_min: null, notes: null, cancel: false } },
    };
    const m = scriptedClient((req) => {
      const results = lastToolResults(req.messages as Msg[]);
      if (results) return text(JSON.stringify(results[0]));
      const said = String(req.messages[req.messages.length - 1].content);
      return toolUse(/move/i.test(said) ? plan.move : plan.book);
    });
    const { amicable, userId, bid, app, cookies } = await setup(m.client);

    const booked = await amicable.chat(userId, "Sam Rivera", bid, null, "Book Edwin Zheng for a foot washing Sunday at 10:30", "text");
    const result = JSON.parse(booked.reply) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: true, outside_hours: "closed" });
    expect(booked.actions[0]).toMatchObject({ kind: "appointment", link: "/app/appointments?date=2026-12-06" });
    // The prompt tells the model that closed days are fine for the owner.
    expect(m.calls[0].system).toContain("Opening hours are for customers, not for the owner");
    expect((m.calls[0].tools as unknown as { name: string; description: string }[]).find((t) => t.name === "create_appointment")?.description).toContain("closed days");

    // The Appointments page (same API, same table) shows it on that Sunday.
    const tz = "America/New_York";
    const week = (from: string, to: string) => app.inject({ method: "GET", url: `/api/b/${bid}/appointments?from=${zonedToEpoch(from, "00:00", tz)}&to=${zonedToEpoch(to, "00:00", tz)}`, cookies });
    const list = (await week("2026-12-05", "2026-12-12")).json() as { service: string; customerName: string; startsAt: number }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ service: "Edwin Foot Washing", customerName: "Edwin Zheng", startsAt: zonedToEpoch("2026-12-06", "10:30", tz) });

    // Later: found by name and date, and moved to Saturday (also closed).
    const moved = await amicable.chat(userId, "Sam Rivera", bid, booked.sessionId, "Move Edwin's foot washing to Saturday at 2", "text", booked.carry);
    expect(JSON.parse(moved.reply)).toMatchObject({ ok: true, outside_hours: "closed" });
    expect(moved.actions[0]).toMatchObject({ kind: "appointment", link: "/app/appointments?date=2026-12-05" });
    const after = (await week("2026-12-05", "2026-12-12")).json() as { startsAt: number; status: string }[];
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ startsAt: zonedToEpoch("2026-12-05", "14:00", tz), status: "booked" });
  });

  it("the owner can also book any time on a closed day from the Book form (the API takes any start)", async () => {
    const { app, bid, cookies } = await setup(scriptedClient(() => text("ok")).client);
    const startsAt = zonedToEpoch("2026-12-06", "19:15", "America/New_York");
    const res = await app.inject({ method: "POST", url: `/api/b/${bid}/appointments`, cookies, payload: { customerName: "Staff meeting", service: "Planning", startsAt, durationMin: 45 } });
    expect(res.statusCode).toBe(201);
  });
});
