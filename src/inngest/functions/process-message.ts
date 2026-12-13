import { and, eq, ne } from "drizzle-orm";
import { classifyIntent, shouldAskIntent } from "@/lib/ai/intent";
import { understand } from "@/lib/ai/understand";
import { parseCommand, runCommand } from "@/lib/commands/router";
import {
  type AnswerInput,
  answerQuestion,
  findTargetQuestion,
  invalidNumberReply,
  type ReplyPlan,
  STALE_TAP_REPLY,
  unreadableTapReply,
} from "@/lib/conversation/answer";
import { followUpQuestion, needsLinkNote } from "@/lib/conversation/kinds";
import { closeWithDefault, logQuestion, type MatchMethod, matchAnswer } from "@/lib/conversation/questions";
import { resolveFreeTextAnswer } from "@/lib/conversation/resolve";
import { routeInbound } from "@/lib/conversation/route";
import { getDb } from "@/lib/db/client";
import { inboundMessages, users } from "@/lib/db/schema";
import { env } from "@/lib/env";
import {
  buildItemDraft,
  EMPTY_TEXT_REPLY,
  formatSavedReply,
  handleIntent,
  hasUnderstandableContent,
  type IngestSource,
  noteSource,
  SOURCE_LABELS,
} from "@/lib/ingest/item";
import { extractLink } from "@/lib/ingest/link";
import { saveItem } from "@/lib/ingest/save";
import { findFirstUrl } from "@/lib/ingest/url";
import { appendPendingNotes, askQuestion, claimPendingNotes, sendText } from "@/lib/whatsapp/client";
import { formatWithPendingNotes } from "@/lib/whatsapp/text";
import { inboundMessageSchema, toInboundReply } from "@/lib/whatsapp/types";
import { inngest, messageReceived, reminderCreated } from "../client";

const FAILURE_REPLY = "Sorry, something went wrong processing that.";

/** Images, documents and voice notes are handled in Phase 5. */
function nonTextReply(type: string): string {
  if (type === "unsupported" || type === "interactive" || type === "button") return "Sorry, I couldn't read that message.";
  return `Got your ${type}. (Processing comes in a later phase.)`;
}

async function getWaId(userId: string): Promise<string | null> {
  const [user] = await getDb().select({ waId: users.waId }).from(users).where(eq(users.id, userId)).limit(1);
  return user?.waId ?? null;
}

export const processMessage = inngest.createFunction(
  {
    id: "process-whatsapp-message",
    triggers: [messageReceived],
    concurrency: { key: "event.data.userId", limit: 1 },
    retries: 3,
    onFailure: async ({ event, error, step }) => {
      const { inboundMessageId, userId } = event.data.event.data;

      await step.run("mark-failed", async () => {
        await getDb()
          .update(inboundMessages)
          .set({ status: "failed", error: error.message.slice(0, 1000) })
          .where(and(eq(inboundMessages.id, inboundMessageId), eq(inboundMessages.userId, userId)));
      });

      await step.run("send-failure-notice", async () => {
        const waId = await getWaId(userId);
        if (!waId) return { status: "skipped" as const };
        return sendText(waId, await appendPendingNotes(userId, FAILURE_REPLY));
      });
    },
  },
  async ({ event, step }) => {
    const { inboundMessageId, userId } = event.data;

    const loaded = await step.run("load-and-mark-processing", async () => {
      const [row] = await getDb()
        .update(inboundMessages)
        .set({ status: "processing", error: null })
        .where(
          and(
            eq(inboundMessages.id, inboundMessageId),
            eq(inboundMessages.userId, userId),
            ne(inboundMessages.status, "done"),
          ),
        )
        .returning({ raw: inboundMessages.raw, waMessageId: inboundMessages.waMessageId });
      if (!row) return null; // missing, or already done (duplicate event)

      const [user] = await getDb()
        .select({ waId: users.waId, timezone: users.timezone })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!user) throw new Error("User row missing for inbound message");

      const parsed = inboundMessageSchema.safeParse(row.raw);
      return {
        waId: user.waId,
        timezone: user.timezone || env.DEFAULT_TIMEZONE,
        waMessageId: row.waMessageId,
        type: parsed.success ? parsed.data.type : "unknown",
        inbound: parsed.success
          ? toInboundReply(parsed.data)
          : { text: null, buttonId: null, buttonTitle: null, contextId: null, errorCodes: [] },
      };
    });
    if (!loaded) return { skipped: true };

    const { inbound, timezone } = loaded;
    const text = (inbound.text ?? "").trim();
    const command = loaded.type === "text" ? parseCommand(text) : null;

    // Order: taps → commands → the question this could answer → normal routing.
    const target = await step.run("find-question", () => findTargetQuestion(userId, inbound));
    const route = routeInbound({ messageType: loaded.type, inbound, isCommand: command !== null, via: target?.via ?? null });

    let plan: ReplyPlan | null = null;

    if (route.type === "unreadable_tap" && target) {
      logQuestion("unreadable-tap", { questionId: target.question.id, kind: target.question.kind });
      plan = { reply: unreadableTapReply(target.question) }; // the question stays open
    } else if (route.type === "stale_tap") {
      plan = { reply: STALE_TAP_REPLY };
    } else if (route.type === "command" && command) {
      // Commands have side effects, so they run in their own memoized step.
      plan = await step.run("run-command", () => runCommand(command, { userId }));
    } else if (route.type === "answer" && target) {
      const q = target.question;
      const match = matchAnswer(q, inbound);
      let input: AnswerInput | null = null;
      let method: MatchMethod | "skip" | null = null;

      if (match.type === "option") {
        input = { optionId: match.optionId, text: null };
        method = match.method;
      } else if (match.type === "skip") {
        input = { optionId: null, text: null, skip: true };
        method = "skip";
      } else if (match.type === "invalid_number") {
        plan = { reply: invalidNumberReply(match.max) }; // the question stays open
      } else if (match.type === "wrong_question") {
        plan = { reply: STALE_TAP_REPLY };
      } else if (text) {
        // Not a clear answer: one model call says what it means for this question
        // (a typed date for date_pick, an option or free text otherwise) or that it is something new.
        const resolved = await step.run("resolve-answer", () => resolveFreeTextAnswer(q, text, { now: new Date(), timezone }));
        if (resolved.relation === "answer") {
          input = { optionId: resolved.optionId, text: resolved.text, date: resolved.date };
          method = "ai";
        }
      }

      if (input) {
        const answer = input;
        plan = await step.run("answer-question", () => {
          logQuestion("answer", { questionId: q.id, kind: q.kind, via: target.via, method });
          return answerQuestion(q, answer, { userId, inboundMessageId, timezone });
        });
      }
    }

    if (!plan) {
      // A new message: an open question it didn't answer gets its safe default and is superseded.
      if (target?.question.status === "open") {
        const q = target.question;
        await step.run("supersede-question", () => closeWithDefault(q, "superseded"));
      }

      if (loaded.type !== "text") {
        plan = { reply: nonTextReply(loaded.type) };
      } else if (!text) {
        plan = { reply: EMPTY_TEXT_REPLY };
      } else {
        // A URL anywhere in the text means "save this link"; the rest of the text is the user's note.
        const link = findFirstUrl(text);
        const classified = link ? null : await step.run("classify-intent", () => classifyIntent(text));
        const intent = classified?.intent ?? "save_note";

        if (intent !== "save_note") {
          plan = handleIntent(intent, text);
        } else {
          // Save first, then (maybe) ask: ignoring the question must lose nothing.
          const note = link ? link.note : "";
          const source: IngestSource = link
            ? await step.run("extract-link", () => extractLink(link.url, link.note))
            : noteSource(text);

          const understanding = hasUnderstandableContent(source, note)
            ? await step.run("understand", () =>
                understand(source.content, {
                  now: new Date(),
                  timezone,
                  sourceLabel: SOURCE_LABELS[source.sourceType],
                  url: source.sourceUrl,
                  note,
                  hint: source.hint,
                }),
              )
            : null;

          const draft = buildItemDraft(source, note, understanding);
          const { itemId } = await step.run("save-item", () => saveItem(userId, loaded.waMessageId, draft));
          plan = {
            reply: formatSavedReply(draft),
            question: followUpQuestion({
              inboundMessageId,
              itemId,
              text,
              timezone,
              intent: classified?.raw ?? null,
              askIntent: classified ? shouldAskIntent(classified.raw, text) : false,
              linkNote: { needed: link !== null && needsLinkNote(source, note), hint: source.hint },
              title: draft.title,
              dateQuestion: draft.dateQuestion,
              suggestedReminder: draft.suggestedReminder,
            }),
          };
        }
      }
    }

    const final = plan;
    // The composed reply (which claims pending notes) is memoized, so a retried
    // send re-uses it instead of claiming notes again. With no text reply, the
    // notes go in their own message before the question.
    const replyText = await step.run("compose-reply", async () => {
      const notes = await claimPendingNotes(userId);
      if (final.reply) return formatWithPendingNotes(final.reply, notes);
      return notes.length > 0 ? notes.join("\n\n") : null;
    });

    const sent = replyText ? await step.run("send-reply", () => sendText(loaded.waId, replyText)) : null;

    // The question goes after the text ("✅ Saved" first), as its own message.
    const question = final.question;
    const asked = question ? await step.run("ask-question", () => askQuestion(userId, loaded.waId, question)) : null;

    // After the reply, so "📅 Added" arrives after the command's own answer.
    if (final.reminderCreatedId) {
      const reminderId = final.reminderCreatedId;
      await step.sendEvent(
        "emit-reminder-created",
        reminderCreated.create({ reminderId, userId }, { id: `reminder-created-${reminderId}` }),
      );
    }

    await step.run("mark-done", async () => {
      await getDb()
        .update(inboundMessages)
        .set({ status: "done", error: null })
        .where(and(eq(inboundMessages.id, inboundMessageId), eq(inboundMessages.userId, userId)));
    });

    return { sent: sent?.status ?? null, asked: asked?.status ?? null };
  },
);
