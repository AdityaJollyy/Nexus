import { and, eq, ne } from "drizzle-orm";
import { classifyIntent } from "@/lib/ai/intent";
import { understand } from "@/lib/ai/understand";
import { type CommandResult, parseCommand, runCommand } from "@/lib/commands/router";
import { getDb } from "@/lib/db/client";
import { inboundMessages, users } from "@/lib/db/schema";
import { env } from "@/lib/env";
import {
  buildItemDraft,
  EMPTY_TEXT_REPLY,
  formatSavedReply,
  hasUnderstandableContent,
  type IngestSource,
  noteSource,
  QUESTION_REPLY,
  REMINDER_REPLY,
  SMALLTALK_REPLY,
  SOURCE_LABELS,
} from "@/lib/ingest/item";
import { extractLink } from "@/lib/ingest/link";
import { saveItem } from "@/lib/ingest/save";
import { findFirstUrl } from "@/lib/ingest/url";
import { appendPendingNotes, sendText } from "@/lib/whatsapp/client";
import { inboundMessageSchema } from "@/lib/whatsapp/types";
import { inngest, messageReceived, reminderCreated } from "../client";

const FAILURE_REPLY = "Sorry, something went wrong processing that.";

/** Images, documents and voice notes are handled in Phase 5. */
function nonTextReply(type: string): string {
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
        text: parsed.success ? parsed.data.text?.body : undefined,
      };
    });
    if (!loaded) return { skipped: true };

    const text = loaded.type === "text" ? (loaded.text ?? "").trim() : "";
    // Commands first. They have side effects, so they run in their own memoized step.
    const command = loaded.type === "text" ? parseCommand(loaded.text) : null;

    let result: CommandResult;
    if (command) {
      result = await step.run("run-command", () => runCommand(command, { userId }));
    } else if (loaded.type !== "text") {
      result = { reply: nonTextReply(loaded.type) };
    } else if (!text) {
      result = { reply: EMPTY_TEXT_REPLY };
    } else {
      // A URL anywhere in the text means "save this link"; the rest of the text is the user's note.
      const link = findFirstUrl(text);
      const intent = link ? "save_note" : (await step.run("classify-intent", () => classifyIntent(text))).intent;

      if (intent === "question") {
        result = { reply: QUESTION_REPLY };
      } else if (intent === "reminder") {
        result = { reply: REMINDER_REPLY };
      } else if (intent === "smalltalk") {
        result = { reply: SMALLTALK_REPLY };
      } else {
        const note = link ? link.note : "";
        const source: IngestSource = link
          ? await step.run("extract-link", () => extractLink(link.url, link.note))
          : noteSource(text);

        const understanding = hasUnderstandableContent(source, note)
          ? await step.run("understand", () =>
              understand(source.content, {
                now: new Date(),
                timezone: loaded.timezone,
                sourceLabel: SOURCE_LABELS[source.sourceType],
                url: source.sourceUrl,
                note,
                hint: source.hint,
              }),
            )
          : null;

        const draft = buildItemDraft(source, note, understanding);
        await step.run("save-item", () => saveItem(userId, loaded.waMessageId, draft));
        result = { reply: formatSavedReply(draft, loaded.timezone) };
      }
    }

    // Separate steps: the composed reply (which claims pending notes) is memoized,
    // so a retried send re-uses it instead of claiming notes again.
    const reply = await step.run("compose-reply", () => appendPendingNotes(userId, result.reply));

    const sent = await step.run("send-reply", () => sendText(loaded.waId, reply));

    // After the reply, so "📅 Added" arrives after the command's own answer.
    if (result.reminderCreatedId) {
      const reminderId = result.reminderCreatedId;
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

    return { sent: sent.status };
  },
);
