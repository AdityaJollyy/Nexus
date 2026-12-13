import { describe, expect, it } from "vitest";
import type { Understanding } from "@/lib/ai/understand";
import { buildItemDraft, formatSavedReply, hasUnderstandableContent, type IngestSource, noteSource } from "./item";
import { INSTAGRAM_NOTICE } from "./link";

const TZ = "Asia/Kolkata";

const understanding: Understanding = {
  title: "Rust ownership explained",
  summary: "A walkthrough of borrowing and lifetimes.",
  topic: "rust",
  content_kind: "article",
  priority: "low",
  entities: [{ name: "Rust", type: "tech" }],
  action_items: [],
  suggested_reminder: null,
};

const webSource: IngestSource = {
  sourceType: "link",
  sourceUrl: "https://www.example.com/rust",
  title: "Rust ownership",
  content: "Title: Rust ownership\n\nBody text",
  notice: null,
  hint: null,
};

describe("formatSavedReply", () => {
  it("uses the specified format", () => {
    const draft = buildItemDraft(webSource, "", understanding);
    expect(formatSavedReply(draft, TZ)).toBe(
      "✅ Saved: *Rust ownership explained*\nA walkthrough of borrowing and lifetimes.\n🏷 rust · low",
    );
  });

  it("adds the found date in the user's time zone", () => {
    const draft = buildItemDraft(webSource, "", {
      ...understanding,
      priority: "high",
      suggested_reminder: { title: "Deadline", startAt: "2026-12-19T12:30:00Z", allDay: false },
    });
    expect(formatSavedReply(draft, TZ)).toBe(
      "✅ Saved: *Rust ownership explained*\nA walkthrough of borrowing and lifetimes.\n🏷 rust · high\n" +
        "📅 Found a date: Sat 19 Dec, 6:00 PM.",
    );
  });

  it("shows only the day for an all-day date", () => {
    const draft = buildItemDraft(webSource, "", {
      ...understanding,
      suggested_reminder: { title: "Exam", startAt: "2026-12-19T00:00:00+05:30", allDay: true },
    });
    expect(formatSavedReply(draft, TZ)).toContain("📅 Found a date: Sat 19 Dec.");
  });

  it("keeps the bold title intact when it contains asterisks or newlines", () => {
    const draft = buildItemDraft(webSource, "", { ...understanding, title: "5 *amazing*\ntips" });
    expect(formatSavedReply(draft, TZ).split("\n")[0]).toBe("✅ Saved: *5 amazing tips*");
  });

  it("appends the notice and tolerates a missing summary/topic", () => {
    const instagram: IngestSource = {
      sourceType: "instagram",
      sourceUrl: "https://www.instagram.com/reel/abc/",
      title: null,
      content: "",
      notice: INSTAGRAM_NOTICE,
      hint: null,
    };
    expect(formatSavedReply(buildItemDraft(instagram, "", null), TZ)).toBe(
      `✅ Saved: *Instagram post*\n🏷 medium\n${INSTAGRAM_NOTICE}`,
    );
  });
});

describe("buildItemDraft", () => {
  it("maps understanding to item columns and keeps the user's note in content_text", () => {
    const draft = buildItemDraft(webSource, "read before Monday", {
      ...understanding,
      action_items: ["Read the borrowing chapter"],
      suggested_reminder: { title: "Read", startAt: "2026-12-14T09:00:00+05:30", allDay: false },
    });
    expect(draft).toEqual({
      sourceType: "link",
      sourceUrl: "https://www.example.com/rust",
      title: "Rust ownership explained",
      summary: "A walkthrough of borrowing and lifetimes.",
      contentText: "Note: read before Monday\n\nTitle: Rust ownership\n\nBody text",
      topic: "rust",
      contentKind: "article",
      priority: "low",
      entities: [{ name: "Rust", type: "tech" }],
      actionItems: ["Read the borrowing chapter"],
      suggestedReminder: { title: "Read", startAt: "2026-12-14T09:00:00+05:30", allDay: false },
      notice: null,
    });
  });

  it("falls back to sensible defaults without understanding", () => {
    const unreadable: IngestSource = { ...webSource, title: null, content: "", notice: "Couldn't open that page" };
    expect(buildItemDraft(unreadable, "", null)).toMatchObject({
      title: "example.com",
      summary: null,
      contentText: null,
      topic: null,
      contentKind: "article",
      priority: "medium",
      entities: [],
      actionItems: [],
      suggestedReminder: null,
    });
    expect(buildItemDraft({ ...webSource, sourceType: "youtube", title: null }, "", null)).toMatchObject({
      title: "YouTube video",
      contentKind: "video",
    });
  });

  it("stores a text note as source_type text", () => {
    const draft = buildItemDraft(noteSource("  Wifi password at Ana's is tulip42  "), "", {
      ...understanding,
      content_kind: "note",
    });
    expect(draft).toMatchObject({ sourceType: "text", sourceUrl: null, contentText: "Wifi password at Ana's is tulip42" });
  });
});

describe("hasUnderstandableContent", () => {
  it("needs either content or a note", () => {
    const empty: IngestSource = { ...webSource, content: "" };
    expect(hasUnderstandableContent(empty, "")).toBe(false);
    expect(hasUnderstandableContent(empty, "  ")).toBe(false);
    expect(hasUnderstandableContent(empty, "my note")).toBe(true);
    expect(hasUnderstandableContent(webSource, "")).toBe(true);
  });
});
