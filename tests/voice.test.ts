import { describe, expect, it } from "vitest";
import { speakable } from "../src/voice";

describe("speakable (text read aloud by the chat voice)", () => {
  it("drops markdown symbols but keeps the words", () => {
    expect(speakable("## Today\n- **3 orders** waiting\n- Call [Riverton Produce](/app/tasks)")).toBe("Today 3 orders waiting Call Riverton Produce");
  });
  it("skips code blocks, keeps inline code text and reads underscores as spaces", () => {
    expect(speakable("Set `GROQ_API_KEY` first.\n```\nsecret\n```\nDone.")).toBe("Set GROQ API KEY first. Done.");
  });
  it("returns an empty string for nothing speakable", () => {
    expect(speakable("**  **")).toBe("");
  });
});
