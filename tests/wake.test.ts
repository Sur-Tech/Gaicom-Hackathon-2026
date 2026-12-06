// The wake word and the clean-mic rules: only "Hey Amicable" (and close variants) wakes it;
// stray words, mumbles and quiet background voices are ignored; the mic is deaf while it talks.
import { describe, expect, it } from "vitest";
import { WAKE_WORD, tooShort, MIC_CONSTRAINTS, LevelGate, VAD, POST_SPEECH_MS, MIN_CONFIDENCE } from "../src/voice";
import { MULTI_STEP } from "../server/ai/assistant";

describe("wake word", () => {
  it("wakes on Hey Amicable and close variants", () => {
    for (const said of ["hey amicable", "Hey Amicable, show me the kitchen", "amicable", "hey amiable", "ok amicable", "hi ami cable", "Amicabel what's up"]) {
      expect(WAKE_WORD.test(said), said).toBe(true);
    }
  });
  it("ignores everything else", () => {
    for (const said of ["the customers are amiable today", "hey Amy", "can you pass the cable", "America", "hey there", "a mic check"]) {
      expect(WAKE_WORD.test(said), said).toBe(false);
    }
  });
});

describe("clean mic", () => {
  it("asks the browser for echo cancellation, noise suppression and auto gain", () => {
    expect(MIC_CONSTRAINTS.audio).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  });
  it("drops stray single words but keeps real one-word answers", () => {
    expect(tooShort("uh")).toBe(true);
    expect(tooShort("the")).toBe(true);
    expect(tooShort("")).toBe(true);
    for (const w of ["yes", "No.", "stop", "okay", "12"]) expect(tooShort(w), w).toBe(false);
    expect(tooShort("show kitchen")).toBe(false);
  });
  it("stays deaf for a moment after it stops talking, and needs a confident transcript", () => {
    expect(POST_SPEECH_MS).toBeGreaterThanOrEqual(300);
    expect(POST_SPEECH_MS).toBeLessThanOrEqual(500);
    expect(MIN_CONFIDENCE).toBeGreaterThanOrEqual(0.55);
  });
});

describe("voice level gate", () => {
  /** Feed `ms` of audio at a steady level, one reading per frame. */
  const feed = (g: LevelGate, rms: number, from: number, ms: number) => {
    for (let t = from; t < from + ms; t += VAD.frameMs) g.push(rms, t);
    return from + ms;
  };
  it("counts someone talking into the mic as speech", () => {
    const g = new LevelGate();
    let t = feed(g, 0.003, 0, 2000); // a quiet room
    const start = t;
    t = feed(g, 0.09, t, 800); // the owner talks
    expect(g.ready).toBe(true);
    expect(g.speechMs(start)).toBeGreaterThanOrEqual(VAD.minSpeechMs);
  });
  it("ignores quiet chatter across the room and a voice on another call", () => {
    const g = new LevelGate();
    const t = feed(g, 0.004, 0, 2000);
    feed(g, 0.011, t, 3000); // distant voices: louder than silence, well under the threshold
    expect(g.speechMs(t)).toBe(0);
  });
  it("ignores a short bump (a cough, a door)", () => {
    const g = new LevelGate();
    let t = feed(g, 0.003, 0, 2000);
    const start = t;
    t = feed(g, 0.2, t, 100);
    feed(g, 0.003, t, 1000);
    expect(g.speechMs(start)).toBeLessThan(VAD.minSpeechMs);
  });
  it("gets used to a steady noisy room, but the owner still gets through", () => {
    const g = new LevelGate();
    let t = feed(g, 0.025, 0, 60_000); // a fan or a busy kitchen, all the time
    const start = t;
    t = feed(g, 0.025, t, 2000);
    expect(g.speechMs(start)).toBe(0); // the room on its own isn't speech any more
    const talk = t;
    feed(g, 0.12, t, 600);
    expect(g.speechMs(talk)).toBeGreaterThanOrEqual(VAD.minSpeechMs);
  });
  it("doesn't judge before it has real readings (a blocked mic reads zeros)", () => {
    const g = new LevelGate();
    feed(g, 0, 0, 2000);
    expect(g.ready).toBe(false);
  });
});

describe("multi-part requests", () => {
  it("spots a message that asks for several things", () => {
    expect(MULTI_STEP.test("Add a calzone for $14 and put it on tomorrow's specials")).toBe(true);
    expect(MULTI_STEP.test("Take the knots off the menu, then email Jersey Dairy")).toBe(true);
    expect(MULTI_STEP.test("Take an order for 2 large pepperonis for John")).toBe(false);
    expect(MULTI_STEP.test("Turn on Appointments and Invoices")).toBe(false);
  });
});
