import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: {} }));

import { intentSchema, MIN_CONFIDENCE, resolveIntent } from "./intent";

describe("resolveIntent", () => {
  it("keeps confident classifications", () => {
    expect(resolveIntent({ intent: "question", confidence: 0.9 })).toBe("question");
    expect(resolveIntent({ intent: "reminder", confidence: MIN_CONFIDENCE })).toBe("reminder");
    expect(resolveIntent({ intent: "smalltalk", confidence: 0.95 })).toBe("smalltalk");
  });

  it("falls back to save_note when unsure, so nothing is lost", () => {
    expect(resolveIntent({ intent: "smalltalk", confidence: 0.4 })).toBe("save_note");
    expect(resolveIntent({ intent: "question", confidence: 0.59 })).toBe("save_note");
    expect(resolveIntent({ intent: "save_note", confidence: 0.1 })).toBe("save_note");
  });
});

describe("intentSchema", () => {
  it("accepts only the four intents and a 0..1 confidence", () => {
    expect(intentSchema.safeParse({ intent: "save_note", confidence: 0.8 }).success).toBe(true);
    expect(intentSchema.safeParse({ intent: "search", confidence: 0.8 }).success).toBe(false);
    expect(intentSchema.safeParse({ intent: "question", confidence: 1.5 }).success).toBe(false);
  });
});
