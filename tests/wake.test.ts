// The wake word and the clean-mic rules: only "Hey Amicable" (and close variants) wakes it;
// stray words and mumbles are ignored; the mic is deaf while it talks.
import { describe, expect, it } from "vitest";
import { WAKE_WORD, tooShort, MIC_CONSTRAINTS, POST_SPEECH_MS, MIN_CONFIDENCE } from "../src/voice";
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
    expect(MIN_CONFIDENCE).toBe(0.45);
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
