import { and, eq } from "drizzle-orm";
import { futureReminderOrNull, understand } from "@/lib/ai/understand";
import { createReminderForItem, itemReminderReply } from "@/lib/calendar/item-reminder";
import { getDb } from "@/lib/db/client";
import { items } from "@/lib/db/schema";
import {
  buildItemDraft,
  formatSavedReply,
  handleIntent,
  type IngestSource,
  type IngestSourceType,
  SOURCE_LABELS,
} from "@/lib/ingest/item";
import type { InboundReply } from "@/lib/whatsapp/types";
import {
  type DateCandidate,
  type DatePickContext,
  datePickSpec,
  INTENT_OPTIONS,
  type IntentUnclearContext,
  type LinkNoteContext,
  type OfferReminderContext,
  offerReminderSpec,
} from "./kinds";
import {
  ANSWERABLE_STATUSES,
  claimAnswer,
  closeWithDefault,
  decodeButtonId,
  findQuestionByWaMessageId,
  findRecentQuestion,
  getOpenQuestion,
  MAX_ROUNDS,
  type Question,
  type QuestionKind,
  type QuestionSpec,
  resolveQuestion,
} from "./questions";
import type { TargetVia } from "./route";

/** What to send back: an optional text reply, then an optional question. */
export type ReplyPlan = {
  reply: string | null;
  question?: QuestionSpec | null;
  /** Set when a reminders row was created; the caller emits "reminder/created" after replying. */
  reminderCreatedId?: string;
};

export const SKIP_REPLY = "Okay.";
export const TAP_UNREADABLE_REPLY = "I couldn't read that tap — please reply with the number instead.";
export const STALE_TAP_REPLY = "That question isn't open any more.";
export const ALREADY_ANSWERED_REPLY = "That's already been answered.";
export const NOT_UNDERSTOOD_REPLY = "Sorry, I didn't catch that.";
export const KEPT_NOTE_REPLY = "👍 Kept as a note.";
export const NO_REMINDER_REPLY = "Okay, no reminder.";

/** After the last round without a usable answer: the safe default, said plainly. */
export const ROUNDS_EXHAUSTED_REPLY: Record<QuestionKind, string> = {
  intent_unclear: "Okay — I'll keep it as a note.",
  offer_reminder: NO_REMINDER_REPLY,
  date_pick: "Okay — I saved it without a date.",
  link_note: "Okay — I kept the link as it is.",
};

export function invalidNumberReply(max: number): string {
  return max > 0 ? `Please reply with a number from 1 to ${max}, or *skip*.` : NOT_UNDERSTOOD_REPLY;
}

/** "I couldn't read that tap…" plus the options as a numbered list, so the user knows which number to send. */
export function unreadableTapReply(q: Pick<Question, "options">): string {
  if (q.options.length === 0) return TAP_UNREADABLE_REPLY;
  return `${TAP_UNREADABLE_REPLY}\n${q.options.map((o, i) => `${i + 1}) ${o.label}`).join("\n")}`;
}

export type Target = { question: Question; via: TargetVia };

/**
 * Which of the user's questions this message could answer: the one its
 * context.id points at (swipe-reply or tap), else the one its button id names,
 * else the open question. A tap never falls back to the open question.
 */
export async function findTargetQuestion(userId: string, inbound: InboundReply, now: Date = new Date()): Promise<Target | null> {
  if (inbound.contextId) {
    const q = await findQuestionByWaMessageId(userId, inbound.contextId, now);
    if (q) return { question: q, via: "context" };
  }
  if (inbound.buttonId) {
    const decoded = decodeButtonId(inbound.buttonId);
    const q = decoded ? await findRecentQuestion(userId, decoded.questionId, now) : null;
    return q ? { question: q, via: "button" } : null;
  }
  const open = await getOpenQuestion(userId, now);
  return open ? { question: open, via: "open" } : null;
}

/**
 * The answer, from a button/number/label/yes-no match or the free-text
 * resolver; voice transcripts come in as text. `date` is a typed date already
 * validated by acceptDateAnswer (date_pick).
 */
export type AnswerInput = { optionId: string | null; text: string | null; skip?: boolean; date?: DateCandidate | null };

export type AnswerContext = { userId: string; inboundMessageId: string; timezone: string; now?: Date };

/**
 * Acts on an answer. Run inside one memoized step. The answer is claimed
 * atomically first, so a double tap can't act twice; every action is
 * idempotent, so a retried step (same inbound message) can safely redo it.
 */
export async function answerQuestion(q: Question, input: AnswerInput, ctx: AnswerContext): Promise<ReplyPlan> {
  const now = ctx.now ?? new Date();

  if (input.skip) {
    await closeWithDefault(q, "cancelled");
    return { reply: SKIP_REPLY };
  }

  const needsOption = q.options.length > 0;
  // A typed date stands in for an option on date_pick; anything else unusable is another round.
  const hasDate = q.kind === "date_pick" && Boolean(input.date);
  if (needsOption && !input.optionId && !hasDate) {
    if (q.rounds < MAX_ROUNDS) {
      // Same topic, next round: no safe default yet.
      const closed = await resolveQuestion(q.id, ctx.userId, "superseded", { from: ANSWERABLE_STATUSES });
      if (!closed) return { reply: ALREADY_ANSWERED_REPLY };
      return {
        reply: NOT_UNDERSTOOD_REPLY,
        question: { kind: q.kind, question: q.question, options: q.options, context: q.context, rounds: q.rounds + 1 },
      };
    }
    await closeWithDefault(q, "cancelled");
    return { reply: ROUNDS_EXHAUSTED_REPLY[q.kind] };
  }
  if (!needsOption && !input.text?.trim()) {
    await closeWithDefault(q, "cancelled");
    return { reply: SKIP_REPLY };
  }

  const claim = await claimAnswer(q, ctx.inboundMessageId);
  if (claim === "taken") return { reply: ALREADY_ANSWERED_REPLY };

  switch (q.kind) {
    case "intent_unclear":
      return answerIntentUnclear(q.context as IntentUnclearContext, input.optionId!, ctx.userId);
    case "offer_reminder":
      return answerOfferReminder(q.context as OfferReminderContext, input.optionId!, ctx.userId, now);
    case "date_pick":
      return answerDatePick(q.context as DatePickContext, input, ctx, now);
    case "link_note":
      return answerLinkNote(q.context as LinkNoteContext, input.text!.trim(), ctx, now);
  }
}

async function archiveItem(userId: string, itemId: string): Promise<void> {
  await getDb()
    .update(items)
    .set({ status: "archived" })
    .where(and(eq(items.id, itemId), eq(items.userId, userId)));
}

async function answerIntentUnclear(c: IntentUnclearContext, optionId: string, userId: string): Promise<ReplyPlan> {
  const option = Object.hasOwn(INTENT_OPTIONS, optionId) ? INTENT_OPTIONS[optionId as keyof typeof INTENT_OPTIONS] : null;
  if (!option) return { reply: KEPT_NOTE_REPLY };
  // It wasn't meant as a note: archive it, then do what the user meant with the original text.
  await archiveItem(userId, c.itemId);
  return handleIntent(option.intent, c.text);
}

async function answerOfferReminder(c: OfferReminderContext, optionId: string, userId: string, now: Date): Promise<ReplyPlan> {
  if (optionId !== "yes") return { reply: NO_REMINDER_REPLY };
  return itemReminderReply(await createReminderForItem(userId, c.itemId, now));
}

async function answerDatePick(c: DatePickContext, input: AnswerInput, ctx: AnswerContext, now: Date): Promise<ReplyPlan> {
  const { optionId } = input;
  const picked = optionId && Object.hasOwn(c.candidates, optionId) ? c.candidates[optionId] : null;
  // A typed date is used exactly like a picked option.
  const candidate = picked ?? input.date ?? null;
  const reminder = candidate && futureReminderOrNull({ title: c.title, ...candidate }, now, ctx.timezone);
  if (!reminder) return { reply: "That date has already passed, so I saved it without a date." };

  await getDb()
    .update(items)
    .set({ suggestedReminder: reminder })
    .where(and(eq(items.id, c.itemId), eq(items.userId, ctx.userId)));
  // New topic: whether to put the date on the calendar.
  return {
    reply: null,
    question: offerReminderSpec({ inboundMessageId: c.inboundMessageId, itemId: c.itemId, reminder }, ctx.timezone, "Got it"),
  };
}

const LINK_SOURCE_TYPES: readonly IngestSourceType[] = ["link", "youtube", "instagram"];

/** content_text with the user's note as written by buildItemDraft, so a retry doesn't add it twice. */
export function stripNote(contentText: string, note: string): string {
  const prefix = `Note: ${note}`;
  if (contentText === prefix) return "";
  return contentText.startsWith(`${prefix}\n\n`) ? contentText.slice(prefix.length + 2) : contentText;
}

async function answerLinkNote(c: LinkNoteContext, note: string, ctx: AnswerContext, now: Date): Promise<ReplyPlan> {
  const db = getDb();
  const [item] = await db
    .select({ sourceType: items.sourceType, sourceUrl: items.sourceUrl, title: items.title, contentText: items.contentText })
    .from(items)
    .where(and(eq(items.id, c.itemId), eq(items.userId, ctx.userId)))
    .limit(1);
  if (!item) return { reply: "I couldn't find that link any more." };

  const sourceType = LINK_SOURCE_TYPES.includes(item.sourceType as IngestSourceType)
    ? (item.sourceType as IngestSourceType)
    : "link";
  const source: IngestSource = {
    sourceType,
    sourceUrl: item.sourceUrl,
    title: item.title,
    content: stripNote(item.contentText ?? "", note),
    notice: null,
    hint: c.hint,
  };
  const understanding = await understand(source.content, {
    now,
    timezone: ctx.timezone,
    sourceLabel: SOURCE_LABELS[sourceType],
    url: source.sourceUrl,
    note,
    hint: source.hint,
  });
  const draft = buildItemDraft(source, note, understanding);

  await db
    .update(items)
    .set({
      title: draft.title,
      summary: draft.summary,
      contentText: draft.contentText,
      topic: draft.topic,
      contentKind: draft.contentKind,
      priority: draft.priority,
      entities: draft.entities,
      actionItems: draft.actionItems,
      suggestedReminder: draft.suggestedReminder,
    })
    .where(and(eq(items.id, c.itemId), eq(items.userId, ctx.userId)));

  const base = { inboundMessageId: c.inboundMessageId, itemId: c.itemId };
  const question = draft.dateQuestion
    ? datePickSpec({ ...base, title: draft.title, originalText: note }, draft.dateQuestion, ctx.timezone)
    : draft.suggestedReminder
      ? offerReminderSpec({ ...base, reminder: draft.suggestedReminder }, ctx.timezone)
      : null;
  return { reply: formatSavedReply(draft), question };
}
