import { and, eq, ne } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { inboundMessages, users } from "@/lib/db/schema";
import { appendPendingNotes, sendText } from "@/lib/whatsapp/client";
import { type CommandResult, parseCommand, runCommand } from "@/lib/commands/router";
import { inboundMessageSchema } from "@/lib/whatsapp/types";
import { inngest, messageReceived, reminderCreated } from "../client";

const FAILURE_REPLY = "Sorry, something went wrong processing that.";

function composeReply(type: string, text: string | undefined): string {
  if (type === "text") return `You said: ${text ?? ""}`;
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
        .returning({ raw: inboundMessages.raw });
      if (!row) return null; // missing, or already done (duplicate event)

      const waId = await getWaId(userId);
      if (!waId) throw new Error("User row missing for inbound message");

      const parsed = inboundMessageSchema.safeParse(row.raw);
      return {
        waId,
        type: parsed.success ? parsed.data.type : "unknown",
        text: parsed.success ? parsed.data.text?.body : undefined,
      };
    });
    if (!loaded) return { skipped: true };

    // Commands first; the echo is the fallback. Commands have side effects, so
    // they run in their own memoized step.
    const command = loaded.type === "text" ? parseCommand(loaded.text) : null;
    const result: CommandResult = command
      ? await step.run("run-command", () => runCommand(command, { userId }))
      : { reply: composeReply(loaded.type, loaded.text) };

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
