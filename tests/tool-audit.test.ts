// The tool audit in the test suite: every Amicable tool, called the way Amicable calls it, with a
// correct, a missing and a bad input, on a throwaway copy of the database. Every UI action has
// a tool, outgoing and destructive actions ask first, and the real database is left untouched.
import { describe, expect, it } from "vitest";
import { makeEnv, restaurant, scriptedClient, text, toolUse } from "./helpers";
import { runToolAudit } from "../server/ai/toolAudit";
import { FallbackClient } from "../server/ai/client";

const ANALYSIS = {
  suggested_title: "Cooler checklist", category: "Other", summary: "A daily walk-in cooler temperature check. Keep it at 38F or below.", key_details: [], missing_information: [],
  action_items: ["Log the temperature every morning"], important_dates: [], expiration_date: null, form_sections: [],
};

describe("switching AI providers mid-task", () => {
  it("the backup gets earlier tool steps as plain text (it can't read the other provider's tool calls)", async () => {
    const seen: unknown[] = [];
    const primary = { name: "gemini", create: async () => { throw new Error("429 rate limit"); } };
    const backup = { name: "groq", create: async (req: { messages: unknown[] }) => { seen.push(...req.messages); return { content: [{ type: "text" as const, text: "ok" }], stop_reason: "end_turn" }; } };
    const fb = new FallbackClient(primary as never, backup as never);
    await fb.create({ system: "s", messages: [
      { role: "user", content: "what's cooking?" },
      { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "kitchen_orders", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "{\"ok\":true,\"active\":[]}" }] },
    ] } as never);
    expect(seen).toEqual([
      { role: "user", content: "what's cooking?" },
      { role: "assistant", content: "(I used the tool kitchen_orders with {})" },
      { role: "user", content: "(Result of kitchen_orders: {\"ok\":true,\"active\":[]})\nContinue: answer the owner or call the next tool." },
    ]);
  });
});

describe("tool audit", () => {
  it("every tool passes its correct, missing and bad input, and every UI action has a tool", async () => {
    const m = scriptedClient((req) => (req.tools?.some((t) => t.name === "save_analysis") ? toolUse({ name: "save_analysis", input: ANALYSIS })
      : req.tools?.some((t) => t.name === "save_document") ? toolUse({ name: "save_document", input: { title: "Thank you", content_markdown: "Thanks for the order!" } })
      : text("Thank you letter\n\nThanks for the order!")));
    const env = await makeEnv({ client: m.client });
    const r = await restaurant(env.s, "Slice Spot");
    // A demo business (simulate_week is demo-only) with a couple of contacts to email and call.
    env.s.db.prepare("UPDATE businesses SET is_demo = 1 WHERE id = ?").run(r.business.id);
    env.s.contacts.create(r.business.id, { name: "Jersey Dairy", kind: "supplier", role: "cheese supplier", email: "orders@jerseydairy.example", phone: "(555) 010-4410" });
    env.s.contacts.create(r.business.id, { name: "Sam Rivera", kind: "staff", role: "Kitchen manager", phone: "(555) 010-5512", email: "sam@amicable.example" });
    const before = (env.s.db.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n;

    const report = await runToolAudit(env.s, r.business.id, { userId: r.user.id, userName: "Owner" });
    const failing = report.tools.filter((t) => !t.pass).map((t) => `${t.tool}: ${t.error}`);
    expect(failing).toEqual([]);
    expect(report.tools.length).toBeGreaterThanOrEqual(57);
    expect(report.uiActions.filter((u) => !u.present)).toEqual([]);
    // Outgoing and destructive tools asked before acting.
    for (const t of ["send_email", "make_call", "delete_task", "delete_customer", "delete_appointment", "delete_expense", "delete_document", "reply_to_customer", "simulate_week"]) {
      expect(report.tools.find((x) => x.tool === t)?.cases[0].result, t).toMatch(/^asked "/);
    }
    // The audit ran on a copy: the real database didn't change.
    expect((env.s.db.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n).toBe(before);
    expect(env.s.workspace(r.business.id).listTasks({ includeDone: true })).toHaveLength(0);
  }, 60_000);
});
