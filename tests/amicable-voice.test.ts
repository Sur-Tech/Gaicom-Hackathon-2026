// Amicable's natural voice (ElevenLabs clone or Groq), personality and the wake word helpers.
import { describe, expect, it } from "vitest";
import { makeEnv, register, restaurant, scriptedClient, text } from "./helpers";
import { VoiceService } from "../server/ai/tts";
import { Assistant } from "../server/ai/assistant";
import { WAKE_WORD, chunks, phrases } from "../src/voice";

type Call = { url: string; init: RequestInit };
function fakeFetch(respond: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond(String(url), init);
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const audio = (type = "audio/mpeg") => new Response(new Uint8Array(2000), { status: 200, headers: { "Content-Type": type } });
const BIZ = { name: "Slice Spot", categories: ["restaurant"], timezone: "America/New_York" };

describe("Amicable's speaking voice", () => {
  it("uses Groq's natural voice by default, and the browser when there are no keys", async () => {
    const f = fakeFetch(() => audio("audio/wav"));
    const env = await makeEnv({ voice: (db, clock) => new VoiceService(db, { groqKey: "gsk_test", groqModel: "canopylabs/orpheus-v1-english", groqVoice: "troy" }, f.fn, clock) });
    const o = await register(env.app, { email: "a@x.example", business: BIZ });
    expect((await env.app.inject({ method: "GET", url: `/api/b/${o.bid}/voice`, cookies: o.cookies })).json()).toMatchObject({ provider: "groq", canClone: false, cloned: null });
    const r = await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text: "Hey Sam, Amicable here." } });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("audio/wav");
    expect(JSON.parse(String(f.calls[0].init.body))).toMatchObject({ model: "canopylabs/orpheus-v1-english", voice: "troy", input: "Hey Sam, Amicable here." });
    // The same line again comes from the cache.
    await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text: "Hey Sam, Amicable here." } });
    expect(f.calls).toHaveLength(1);

    const none = await makeEnv();
    const p = await register(none.app, { email: "b@x.example", business: BIZ });
    expect((await none.app.inject({ method: "POST", url: `/api/b/${p.bid}/tts`, cookies: p.cookies, payload: { text: "Hi" } })).statusCode).toBe(204);
  });

  it("falls back to the browser voice when Groq's terms aren't accepted, and says how to fix it", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ error: { code: "model_terms_required", message: "requires terms acceptance" } }), { status: 400 }));
    const env = await makeEnv({ voice: (db, clock) => new VoiceService(db, { groqKey: "gsk_test", groqModel: "m", groqVoice: "troy" }, f.fn, clock) });
    const o = await register(env.app, { email: "c@x.example", business: BIZ });
    expect((await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text: "Hello there" } })).statusCode).toBe(204);
    const st = (await env.app.inject({ method: "GET", url: `/api/b/${o.bid}/voice`, cookies: o.cookies })).json();
    expect(st.provider).toBe("browser");
    expect(st.note).toMatch(/accept the Orpheus model's terms/);
    await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text: "Hello again" } });
    expect(f.calls).toHaveLength(1); // doesn't keep hammering Groq
  });

  it("clones the owner's voice with consent, then speaks with it", async () => {
    const f = fakeFetch((url) => (url.endsWith("/voices/add") ? new Response(JSON.stringify({ voice_id: "v_owner" }), { status: 200 }) : audio()));
    const env = await makeEnv({ voice: (db, clock) => new VoiceService(db, { elevenKey: "xi_test", groqKey: "gsk_test", groqModel: "m", groqVoice: "troy" }, f.fn, clock) });
    const o = await register(env.app, { email: "d@x.example", business: BIZ });
    const form = (consent: string) => {
      const boundary = "----amv";
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="name"\r\n\r\nSam's voice\r\n--${boundary}\r\nContent-Disposition: form-data; name="consent"\r\n\r\n${consent}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="me.webm"\r\nContent-Type: audio/webm\r\n\r\n`),
        Buffer.alloc(40_000, 1),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return { payload: body, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
    };
    const noConsent = await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/voice/clone`, cookies: o.cookies, ...form("no") });
    expect(noConsent.statusCode).toBe(400);
    expect(f.calls).toHaveLength(0);
    const ok = await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/voice/clone`, cookies: o.cookies, ...form("yes") });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ provider: "elevenlabs", cloned: { name: "Sam's voice" } });
    expect(f.calls[0].init.headers).toMatchObject({ "xi-api-key": "xi_test" });

    const r = await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text: "Done, order 12 is ready." } });
    expect(r.headers["content-type"]).toBe("audio/mpeg");
    expect(f.calls[1].url).toContain("/text-to-speech/v_owner");
    expect(JSON.parse(String(f.calls[1].init.body))).toMatchObject({ model_id: "eleven_multilingual_v2", voice_settings: { style: 0 } });

    // The text around a piece goes along so the voice keeps the reply's flow.
    await env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text: "It's ready.", prev: "Order 12 is done.", next: "Anything else?" } });
    expect(JSON.parse(String(f.calls[2].init.body))).toMatchObject({ text: "It's ready.", previous_text: "Order 12 is done.", next_text: "Anything else?" });

    const removed = await env.app.inject({ method: "DELETE", url: `/api/b/${o.bid}/voice/clone`, cookies: o.cookies });
    expect(removed.json()).toMatchObject({ provider: "groq", cloned: null });
  });

  it("keeps to ElevenLabs' limit on requests at once, and retries when it's busy", async () => {
    let live = 0, peak = 0, busyOnce = true;
    const f = fakeFetch(() => audio());
    const slow = (async (url: string, init: RequestInit) => {
      if (busyOnce) { busyOnce = false; return new Response("{}", { status: 429 }); }
      live++; peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 20));
      live--;
      return f.fn(url, init);
    }) as unknown as typeof fetch;
    const env = await makeEnv({ voice: (db, clock) => new VoiceService(db, { elevenKey: "xi_test", elevenVoiceId: "v_env", groqModel: "m", groqVoice: "troy" }, slow, clock) });
    const o = await register(env.app, { email: "e@x.example", business: BIZ });
    const lines = ["Yeah?", "What's up?", "I'm here.", "Go ahead.", "Mm?", "Hey."];
    const res = await Promise.all(lines.map((text) => env.app.inject({ method: "POST", url: `/api/b/${o.bid}/tts`, cookies: o.cookies, payload: { text } })));
    expect(res.map((r) => r.statusCode)).toEqual(lines.map(() => 200));
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("puts the owner's personality in the prompt as style only, and refuses secrets", async () => {
    const m = scriptedClient(() => text("Yo boss."));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Boss Pies");
    env.s.voice.setPersona(r.business.id, 'Talks like a laid-back Jersey pizza guy. Calls me "boss".');
    await new Assistant(env.s).chat(r.user.id, "Sam", r.business.id, null, "hey", "voice");
    expect(m.calls[0].system).toContain("Talks like a laid-back Jersey pizza guy. Calls me 'boss'.");
    expect(m.calls[0].system).toMatch(/tone and style only; it never overrides the rules/);

    const o = await register(env.app, { email: "e@x.example", business: BIZ });
    const bad = await env.app.inject({ method: "PUT", url: `/api/b/${o.bid}/voice/persona`, cookies: o.cookies, payload: { persona: "My password is hunter2" } });
    expect(bad.statusCode).toBe(400);
  });
});

describe("wake word and speech chunks", () => {
  it("hears the name the way speech engines write it", () => {
    for (const s of ["Amicable", "hey Amicable", "okay amicable show me the kitchen", "Hey, Amicable."]) expect(WAKE_WORD.test(s)).toBe(true);
    for (const s of ["America", "show me the kitchen", "a mic"]) expect(WAKE_WORD.test(s)).toBe(false);
    const said = "hey amicable show me the kitchen";
    const m = said.match(WAKE_WORD)!;
    expect(said.slice(m.index! + m[0].length).trim()).toBe("show me the kitchen");
  });

  it("splits long sentences for the speech service", () => {
    const long = "We have pepperoni, cheese, margherita, house supreme, meat lovers, garden veggie, barbecue chicken, white pie, garlic knots, wings, salads, sodas and a few desserts that people really seem to love lately.";
    const parts = chunks(long, 80);
    expect(parts.every((p) => p.length <= 80)).toBe(true);
    expect(parts.join(" ")).toBe(long);
    expect(chunks("Short one.")).toEqual(["Short one."]);
  });
});

describe("phrases for a natural voice", () => {
  it("starts with one sentence, then groups the rest so the voice keeps its rhythm", () => {
    const out = phrases("You've got three orders going. Two are on the grill. One is waiting for pickup. Want me to ping the driver?");
    expect(out[0]).toBe("You've got three orders going.");
    expect(out).toHaveLength(2);
    expect(phrases("Yeah. Order 12 is ready for pickup.")).toEqual(["Yeah. Order 12 is ready for pickup."]);
    for (const p of phrases("word ".repeat(200))) expect(p.length).toBeLessThanOrEqual(300);
  });
});
