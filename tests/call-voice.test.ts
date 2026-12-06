// Calls speak in Amicable's own voice: the TwiML plays a signed audio link that Twilio fetches
// from us; a link we didn't make is refused; without a voice, Twilio's built-in voice reads it.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse, lastToolResults } from "./helpers";
import { Assistant } from "../server/ai/assistant";
import { Caller } from "../server/caller";
import { VoiceService } from "../server/ai/tts";

const MSG = "Hi Sam, the oven repair is at 9 tomorrow.";

function twilio() {
  const calls: URLSearchParams[] = [];
  const fetchFn = (async (_url: string, init: RequestInit) => {
    calls.push(new URLSearchParams(String(init.body)));
    return new Response(JSON.stringify({ sid: "CA1", status: "queued" }), { status: 201 });
  }) as unknown as typeof fetch;
  return { calls, caller: new Caller({ sid: "AC1", token: "tok", from: "+15550000000" }, fetchFn, "https://amicable.example") };
}

async function setup(withVoice: boolean) {
  const t = twilio();
  const m = scriptedClient((req) => (lastToolResults(req.messages) ? text("ok") : toolUse({ name: "make_call", input: { to: "(973) 555-0142", message: MSG } })));
  const speech = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })) as unknown as typeof fetch;
  const env = await makeEnv({
    client: m.client, caller: t.caller,
    voice: (db, clock) => new VoiceService(db, withVoice ? { elevenKey: "k", elevenVoiceId: "v", groqModel: "x", groqVoice: "x" } : { groqModel: "x", groqVoice: "x" }, speech, clock),
  });
  const r = await restaurant(env.s, "Slice Spot");
  const a = new Assistant(env.s);
  const first = await a.chat(r.user.id, "Sam", r.business.id, null, "call Sam", "voice");
  await a.chat(r.user.id, "Sam", r.business.id, first.sessionId, "yes", "voice");
  return { ...env, ...r, ...t };
}

describe("calls in Amicable's voice", () => {
  it("plays Amicable's voice from a signed link Twilio can fetch", async () => {
    const env = await setup(true);
    expect(env.calls).toHaveLength(1);
    const twiml = env.calls[0].get("Twiml")!;
    const url = /<Play>([^<]+)<\/Play>/.exec(twiml)?.[1].replace(/&amp;/g, "&");
    expect(url).toMatch(new RegExp(`^https://amicable\\.example/api/b/${env.business.id}/hooks/twilio/say\\?m=`));
    const path = url!.replace("https://amicable.example", "");
    const audio = await env.app.inject({ method: "GET", url: path });
    expect(audio.statusCode).toBe(200);
    expect(audio.headers["content-type"]).toBe("audio/mpeg");
    // Change the message or the signature: refused.
    const forged = path.replace(/m=[^&]+/, `m=${Buffer.from("Say something else").toString("base64url")}`);
    expect((await env.app.inject({ method: "GET", url: forged })).statusCode).toBe(403);
    expect((await env.app.inject({ method: "GET", url: path.replace(/s=.+$/, "s=abc") })).statusCode).toBe(403);
  });

  it("without a voice service, Twilio's own voice reads the message", async () => {
    const env = await setup(false);
    expect(env.calls[0].get("Twiml")).toContain(`<Say voice="Polly.Joanna">${MSG}</Say>`);
  });
});
