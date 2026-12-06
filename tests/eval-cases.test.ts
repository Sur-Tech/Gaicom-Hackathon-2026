// The eval set (server/ai/evalCases.ts, run by scripts/eval-amicable.ts against the real model):
// it covers every tool and every kind of request, and its made-up-number check reads speech right.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant } from "./helpers";
import { Assistant } from "../server/ai/assistant";
import { EVAL_CASES } from "../server/ai/evalCases";
import { spokenNumbers, sourceNumbers, unsupported } from "../server/ai/grounding";
import { TOOLS } from "../shared/platform";

describe("eval set", () => {
  it("has 60+ cases, unique ids, every category, and drives every one of Amicable's tools", async () => {
    expect(EVAL_CASES.length).toBeGreaterThanOrEqual(60);
    expect(new Set(EVAL_CASES.map((c) => c.id)).size).toBe(EVAL_CASES.length);
    expect(new Set(EVAL_CASES.map((c) => c.category))).toEqual(new Set(["question", "action", "multi-step", "follow-up", "ambiguous", "can't do", "messy speech", "confirmation"]));
    const env = await makeEnv();
    const r = await restaurant(env.s, "Slice Spot");
    env.s.db.prepare("UPDATE businesses SET is_demo = 1 WHERE id = ?").run(r.business.id);
    env.s.platform.chooseTools(r.business.id, TOOLS.map((t) => t.id), null);
    const covered = new Set(EVAL_CASES.flatMap((c) => c.turns.flatMap((t) => [...(t.tools ?? []), ...(t.anyTools ?? [])])));
    expect(new Assistant(env.s).toolNames(r.business.id).filter((t) => !covered.has(t))).toEqual([]);
  });
});

describe("made-up numbers", () => {
  it("reads numbers the way they're spoken", () => {
    expect(spokenNumbers("That's forty-two bucks, ready in about twenty minutes")).toEqual([42, 20]);
    expect(spokenNumbers("nineteen ninety-nine for the large")).toEqual([19, 99]);
    expect(spokenNumbers("Order 418 is up, $14.50 total")).toEqual([418, 14.5]);
    expect(spokenNumbers("three hundred and twelve")).toEqual([312]);
    expect(spokenNumbers("one sec")).toEqual([1]);
  });
  it("accepts numbers from tool results (cents, list sizes, statuses) and flags the rest", () => {
    const src = sourceNumbers([JSON.stringify({ ok: true, active: [{ number: 418, status: "baking" }, { number: 419, status: "baking" }, { number: 420, status: "scheduled" }], totalCents: 1899 })], "America/New_York");
    expect(unsupported("Three orders in, two in the oven, order 418 is next, $18.99 total, about nineteen bucks", src)).toEqual([]);
    // (157: not a date or clock part, so the test doesn't depend on the time it runs)
    expect(unsupported("We did 157 orders today", src)).toEqual([157]);
    // Phones are stored as +15550147781 and said as (555) 014-7781.
    const phone = sourceNumbers([JSON.stringify({ customers: [{ name: "Denise Park", phone: "+15550147781" }] })], "America/New_York");
    expect(unsupported("Denise's number is 555-014-7781.", phone)).toEqual([]);
    expect(unsupported("Denise's number is (555) 014-9999.", phone)).toEqual([9999]);
  });
});
