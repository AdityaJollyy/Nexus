import { describe, expect, it } from "vitest";
import {
  datePickSpec,
  followUpQuestion,
  INTENT_UNCLEAR_QUESTION,
  intentUnclearOptions,
  LINK_NOTE_QUESTION,
  needsLinkNote,
  offerReminderSpec,
} from "./kinds";
import { renderQuestion } from "./match";

const TZ = "Asia/Kolkata";
const reminder = { title: "Dentist", startAt: "2026-12-19T18:00:00+05:30", allDay: false };
const dateQuestion = {
  question: "Which 5th do you mean?",
  options: [
    { label: "5 Jan", startAt: "2027-01-05T00:00:00+05:30", allDay: true },
    { label: "5 Feb 8pm", startAt: "2027-02-05T20:00:00+05:30", allDay: false },
  ],
};

describe("intentUnclearOptions", () => {
  it("offers Keep note + the classifier's top two non-note intents", () => {
    expect(intentUnclearOptions({ intent: "reminder", alternative: "smalltalk" }).map((o) => o.id)).toEqual([
      "keep",
      "reminder",
      "chat",
    ]);
    expect(intentUnclearOptions({ intent: "smalltalk", alternative: "question" }).map((o) => o.label)).toEqual([
      "Keep note",
      "Just chatting",
      "Search memory",
    ]);
  });

  it("fills from the default order when save_note is one of the two", () => {
    expect(intentUnclearOptions({ intent: "save_note", alternative: "smalltalk" }).map((o) => o.id)).toEqual([
      "keep",
      "chat",
      "search",
    ]);
    expect(intentUnclearOptions({ intent: "save_note", alternative: "save_note" }).map((o) => o.id)).toEqual([
      "keep",
      "search",
      "reminder",
    ]);
  });

  it("always fits in 3 reply buttons", () => {
    const opts = intentUnclearOptions({ intent: "question", alternative: "reminder" });
    expect(renderQuestion("q", INTENT_UNCLEAR_QUESTION, opts).mode).toBe("buttons");
  });
});

describe("offerReminderSpec", () => {
  it("asks with Add reminder / No thanks and keeps the reminder in context", () => {
    const spec = offerReminderSpec({ inboundMessageId: "in", itemId: "it", reminder }, TZ);
    expect(spec).toEqual({
      kind: "offer_reminder",
      question: "📅 Found a date: Sat 19 Dec, 6:00 PM. Add it to your Google Calendar?",
      options: [
        { id: "yes", label: "Add reminder" },
        { id: "no", label: "No thanks" },
      ],
      context: { inboundMessageId: "in", itemId: "it", reminder },
    });
  });
});

describe("datePickSpec", () => {
  it("labels options itself (fits a button) and keeps candidates by option id", () => {
    const spec = datePickSpec(
      { inboundMessageId: "in", itemId: "it", title: "Exam", originalText: "exam on the 5th" },
      dateQuestion,
      TZ,
    );
    expect(spec.question).toBe("Which 5th do you mean?\nTap an option or type a date (e.g. 'June' or '20 Jan').");
    expect(spec.options).toEqual([
      { id: "d1", label: "Tue 5 Jan" },
      { id: "d2", label: "Fri 5 Feb, 8:00 PM" },
    ]);
    expect(spec.context).toEqual({
      inboundMessageId: "in",
      itemId: "it",
      title: "Exam",
      originalText: "exam on the 5th",
      candidates: {
        d1: { startAt: "2027-01-05T00:00:00+05:30", allDay: true },
        d2: { startAt: "2027-02-05T20:00:00+05:30", allDay: false },
      },
    });
    for (const o of spec.options) expect(o.label.length).toBeLessThanOrEqual(20);
  });
});

describe("needsLinkNote", () => {
  it("asks only for a link with nothing readable and no note", () => {
    const unreadable = { sourceUrl: "https://x.com/a", notice: "Couldn't open that page — saved the link with your note." };
    expect(needsLinkNote(unreadable, "")).toBe(true);
    expect(needsLinkNote(unreadable, "  ")).toBe(true);
    expect(needsLinkNote(unreadable, "cafe from the trip")).toBe(false);
    expect(needsLinkNote({ sourceUrl: "https://x.com/a", notice: null }, "")).toBe(false);
    expect(needsLinkNote({ sourceUrl: null, notice: "x" }, "")).toBe(false);
  });
});

describe("followUpQuestion", () => {
  const base = {
    inboundMessageId: "in",
    itemId: "it",
    text: "dentist",
    timezone: TZ,
    intent: { intent: "reminder" as const, alternative: "save_note" as const },
    askIntent: false,
    linkNote: { needed: false, hint: null },
    title: "Dentist",
    dateQuestion: null,
    suggestedReminder: null,
  };

  it("asks nothing when there is nothing to ask", () => {
    expect(followUpQuestion(base)).toBeNull();
  });

  it("asks at most one question, in priority order", () => {
    const all = { ...base, askIntent: true, linkNote: { needed: true, hint: null }, dateQuestion, suggestedReminder: reminder };
    expect(followUpQuestion(all)?.kind).toBe("intent_unclear");
    expect(followUpQuestion({ ...all, askIntent: false })?.kind).toBe("link_note");
    expect(followUpQuestion({ ...all, askIntent: false, linkNote: { needed: false, hint: null } })?.kind).toBe("date_pick");
    expect(followUpQuestion({ ...base, suggestedReminder: reminder })?.kind).toBe("offer_reminder");
  });

  it("stores the original text for date_pick, so a typed answer can be combined with it", () => {
    expect(followUpQuestion({ ...base, dateQuestion })?.context).toMatchObject({ originalText: "dentist" });
  });

  it("stores the original text for intent_unclear and the hint for link_note", () => {
    expect(followUpQuestion({ ...base, askIntent: true })?.context).toEqual({ inboundMessageId: "in", itemId: "it", text: "dentist" });
    const link = followUpQuestion({ ...base, linkNote: { needed: true, hint: "Instagram" } });
    expect(link).toMatchObject({ question: LINK_NOTE_QUESTION, options: [], context: { hint: "Instagram" } });
  });
});
