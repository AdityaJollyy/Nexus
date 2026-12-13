import { beforeEach, describe, expect, it, vi } from "vitest";
import { items } from "@/lib/db/schema";
import { argsOf, createFakeDb, renderSql } from "@/test/fake-db";

const fake = createFakeDb();
const mocks = vi.hoisted(() => ({
  understand: vi.fn(),
  createReminderForItem: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ getDb: () => fake.db }));
vi.mock("@/lib/env", () => ({ env: { MODEL_FAST: "fast", DEFAULT_TIMEZONE: "Asia/Kolkata" } }));
vi.mock("@/lib/ai/understand", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/understand")>()),
  understand: mocks.understand,
}));
vi.mock("@/lib/calendar/item-reminder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar/item-reminder")>()),
  createReminderForItem: mocks.createReminderForItem,
}));

const { answerQuestion, ALREADY_ANSWERED_REPLY, KEPT_NOTE_REPLY, NOT_UNDERSTOOD_REPLY, ROUNDS_EXHAUSTED_REPLY, SKIP_REPLY, stripNote, unreadableTapReply } =
  await import("./answer");
const { SAFE_DEFAULT_ACTIONS, QUESTION_KINDS } = await import("./questions");
const { QUESTION_REPLY } = await import("@/lib/ingest/item");
type Question = import("./match").Question;

const USER = "00000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-12-13T10:00:00Z");
const TZ = "Asia/Kolkata";
const ctx = { userId: USER, inboundMessageId: "inbound-2", timezone: TZ, now: NOW };

function question(overrides: Partial<Question> = {}): Question {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    userId: USER,
    kind: "offer_reminder",
    question: "Add it?",
    options: [
      { id: "yes", label: "Add reminder" },
      { id: "no", label: "No thanks" },
    ],
    context: { inboundMessageId: "inbound-1", itemId: "item-1" },
    status: "open",
    waMessageIds: ["wamid.Q"],
    rounds: 1,
    expiresAt: "2026-12-13T11:00:00.000Z",
    createdAt: "2026-12-13T09:00:00.000Z",
    resolvedAt: null,
    ...overrides,
  };
}

/** The claim UPDATE succeeds (returns the answered row). */
const claimOk = () => fake.queue([{ ...question(), status: "answered", expiresAt: new Date(), createdAt: new Date() }]);

beforeEach(() => {
  fake.reset();
  vi.restoreAllMocks();
  mocks.understand.mockReset();
  mocks.createReminderForItem.mockReset();
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("safe defaults", () => {
  it.each(QUESTION_KINDS)("skip on %s applies its safe default, cancels it and replies 'Okay.'", async (kind) => {
    const action = vi.spyOn(SAFE_DEFAULT_ACTIONS, kind);
    const plan = await answerQuestion(question({ kind }), { optionId: null, text: null, skip: true }, ctx);
    expect(plan).toEqual({ reply: SKIP_REPLY });
    expect(action).toHaveBeenCalledOnce();
    expect(argsOf(fake.batches[0][0], "set")?.[0]).toMatchObject({ status: "cancelled" });
  });

  it.each(QUESTION_KINDS)("the %s default writes nothing (data was saved before asking)", (kind) => {
    expect(SAFE_DEFAULT_ACTIONS[kind](fake.db as never, question({ kind }))).toEqual([]);
  });
});

describe("rounds", () => {
  it("re-asks once when the reply answers but matches no option", async () => {
    fake.queue([{ ...question(), status: "superseded", expiresAt: new Date(), createdAt: new Date() }]);
    const plan = await answerQuestion(question(), { optionId: null, text: "hmm maybe" }, ctx);
    expect(plan.reply).toBe(NOT_UNDERSTOOD_REPLY);
    expect(plan.question).toMatchObject({ kind: "offer_reminder", rounds: 2, options: question().options });
    expect(argsOf(fake.ops[0], "set")?.[0]).toMatchObject({ status: "superseded" });
  });

  it("uses the safe default after the second round", async () => {
    const action = vi.spyOn(SAFE_DEFAULT_ACTIONS, "date_pick");
    const plan = await answerQuestion(question({ kind: "date_pick", rounds: 2 }), { optionId: null, text: "?" }, ctx);
    expect(plan).toEqual({ reply: ROUNDS_EXHAUSTED_REPLY.date_pick });
    expect(action).toHaveBeenCalledOnce();
  });
});

describe("claiming", () => {
  it("does nothing when another message already answered it", async () => {
    fake.queue([], [{ status: "answered", context: { answeredBy: "inbound-other" } }]);
    const plan = await answerQuestion(question(), { optionId: "yes", text: null }, ctx);
    expect(plan).toEqual({ reply: ALREADY_ANSWERED_REPLY });
    expect(mocks.createReminderForItem).not.toHaveBeenCalled();
  });
});

describe("intent_unclear", () => {
  const q = question({
    kind: "intent_unclear",
    options: [
      { id: "keep", label: "Keep note" },
      { id: "search", label: "Search memory" },
      { id: "reminder", label: "Set reminder" },
    ],
    context: { inboundMessageId: "inbound-1", itemId: "item-1", text: "cafe name?" },
  });

  it("keep: leaves the note alone", async () => {
    claimOk();
    expect(await answerQuestion(q, { optionId: "keep", text: null }, ctx)).toEqual({ reply: KEPT_NOTE_REPLY });
    expect(fake.ops.filter((o) => o.table === items)).toHaveLength(0);
  });

  it("search: archives the saved note (scoped to the user) and runs the search handler", async () => {
    claimOk();
    expect(await answerQuestion(q, { optionId: "search", text: null }, ctx)).toEqual({ reply: QUESTION_REPLY });
    const archive = fake.ops.find((o) => o.table === items);
    expect(argsOf(archive, "set")?.[0]).toEqual({ status: "archived" });
    expect(renderSql(argsOf(archive, "where")?.[0]).params).toEqual(["item-1", USER]);
  });
});

describe("offer_reminder", () => {
  it("yes: creates the reminder and asks the caller to emit reminder/created", async () => {
    claimOk();
    mocks.createReminderForItem.mockResolvedValue({
      status: "created",
      reminderId: "rem-1",
      reminderStatus: "pending_calendar",
      title: "Dentist",
      when: "Sat 19 Dec, 6:00 PM",
    });
    const plan = await answerQuestion(question(), { optionId: "yes", text: null }, ctx);
    expect(mocks.createReminderForItem).toHaveBeenCalledWith(USER, "item-1", NOW);
    expect(plan).toEqual({ reply: "Adding *Dentist* (Sat 19 Dec, 6:00 PM) to Google Calendar…", reminderCreatedId: "rem-1" });
  });

  it("no: nothing is created", async () => {
    claimOk();
    expect((await answerQuestion(question(), { optionId: "no", text: null }, ctx)).reply).toBe("Okay, no reminder.");
    expect(mocks.createReminderForItem).not.toHaveBeenCalled();
  });
});

describe("date_pick", () => {
  const q = question({
    kind: "date_pick",
    options: [
      { id: "d1", label: "Tue 5 Jan" },
      { id: "d2", label: "Sat 5 Dec" },
    ],
    context: {
      inboundMessageId: "inbound-1",
      itemId: "item-1",
      title: "Exam",
      candidates: {
        d1: { startAt: "2027-01-05T00:00:00+05:30", allDay: true },
        d2: { startAt: "2026-12-05T00:00:00+05:30", allDay: true },
      },
    },
  });

  it("sets the item's suggested_reminder, then offers to add it", async () => {
    claimOk();
    const plan = await answerQuestion(q, { optionId: "d1", text: null }, ctx);
    const update = fake.ops.find((o) => o.table === items);
    expect(argsOf(update, "set")?.[0]).toEqual({
      suggestedReminder: { title: "Exam", startAt: "2027-01-05T00:00:00+05:30", allDay: true },
    });
    expect(plan.reply).toBeNull();
    expect(plan.question).toMatchObject({
      kind: "offer_reminder",
      question: "📅 Got it: Tue 5 Jan. Add it to your Google Calendar?",
    });
    expect(plan.question?.rounds).toBeUndefined(); // a new topic starts at round 1
  });

  it("refuses a date in the past", async () => {
    claimOk();
    const plan = await answerQuestion(q, { optionId: "d2", text: null }, ctx);
    expect(plan.reply).toMatch(/already passed/);
    expect(fake.ops.find((o) => o.table === items)).toBeUndefined();
  });
});

describe("link_note", () => {
  const q = question({
    kind: "link_note",
    options: [],
    context: { inboundMessageId: "inbound-1", itemId: "item-1", hint: "Instagram link" },
  });
  const understanding = {
    title: "Cafe in Goa",
    summary: "A cafe the user wants to visit.",
    topic: "travel",
    content_kind: "other",
    priority: "low",
    entities: [],
    action_items: [],
    suggested_reminder: null,
    date_question: null,
  };

  it("adds the user's note, re-runs understand and replies with the updated Saved message", async () => {
    claimOk();
    fake.queue([{ sourceType: "instagram", sourceUrl: "https://instagram.com/p/x", title: "Instagram post", contentText: null }]);
    mocks.understand.mockResolvedValue(understanding);

    const plan = await answerQuestion(q, { optionId: null, text: " cafe to try in Goa " }, ctx);

    expect(mocks.understand).toHaveBeenCalledWith("", expect.objectContaining({ note: "cafe to try in Goa", hint: "Instagram link" }));
    const update = fake.ops.filter((o) => o.table === items).find((o) => o.kind === "update");
    expect(argsOf(update, "set")?.[0]).toMatchObject({ title: "Cafe in Goa", contentText: "Note: cafe to try in Goa" });
    expect(plan.reply).toBe("✅ Saved: *Cafe in Goa*\nA cafe the user wants to visit.\n🏷 travel · low");
    expect(plan.question).toBeNull();
  });

  it("an empty reply is treated like skip", async () => {
    expect(await answerQuestion(q, { optionId: null, text: "  " }, ctx)).toEqual({ reply: SKIP_REPLY });
  });
});

describe("helpers", () => {
  it("stripNote removes a note added by an earlier attempt", () => {
    expect(stripNote("Note: hi\n\nTitle: x", "hi")).toBe("Title: x");
    expect(stripNote("Note: hi", "hi")).toBe("");
    expect(stripNote("Title: x", "hi")).toBe("Title: x");
  });

  it("unreadableTapReply lists the options with numbers", () => {
    expect(unreadableTapReply(question())).toBe(
      "I couldn't read that tap — please reply with the number instead.\n1) Add reminder\n2) No thanks",
    );
  });
});
