import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { queueTestingModeWarning } from "@/lib/calendar/testing-warning";
import { getDb } from "@/lib/db/client";
import { pendingNotes, users } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { isAllowedWaId, maskWaId } from "./allowlist";
import { formatWithPendingNotes, splitMessage } from "./text";
import { isWithinReplyWindow } from "./window";

const GRAPH_BASE_URL = "https://graph.facebook.com";
const REQUEST_TIMEOUT_MS = 15_000;
export const MAX_PENDING_NOTES_PER_REPLY = 3;

/** Non-2xx from the Graph API. Carries Meta's error code/message only — never request headers. */
export class WhatsAppApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly code: number | undefined,
    readonly metaMessage: string,
  ) {
    super(`WhatsApp API error (HTTP ${httpStatus}, code ${code ?? "unknown"}): ${metaMessage}`);
    this.name = "WhatsAppApiError";
  }
}

async function postMessages(payload: Record<string, unknown>): Promise<unknown> {
  const url = `${GRAPH_BASE_URL}/${env.GRAPH_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.WHATSAPP_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error;
    const code = typeof error?.code === "number" ? error.code : undefined;
    const message = typeof error?.message === "string" ? error.message.slice(0, 500) : "no error message";
    throw new WhatsAppApiError(res.status, code, message);
  }
  return body;
}

export type SendResult =
  | { status: "sent"; messageIds: string[] }
  | { status: "queued"; pendingNoteId: string; reason: "reply_window_closed" };

/**
 * Sends a text reply. Never sends outside the 24h window: if the user's last
 * inbound message is older than 23h50m the text is stored in `pending_notes`
 * instead, to be appended to their next reply.
 */
export async function sendText(toWaId: string, body: string): Promise<SendResult> {
  if (!isAllowedWaId(toWaId, env.ALLOWED_WA_IDS)) {
    throw new Error(`Refusing to send to non-allowlisted recipient ${maskWaId(toWaId)}`);
  }
  const chunks = splitMessage(body);
  if (chunks.length === 0) throw new Error("Refusing to send an empty message");

  const db = getDb();
  const [user] = await db
    .select({ id: users.id, lastInboundAt: users.lastInboundAt })
    .from(users)
    .where(eq(users.waId, toWaId))
    .limit(1);
  if (!user) throw new Error(`No user row for recipient ${maskWaId(toWaId)}`);

  if (!isWithinReplyWindow(user.lastInboundAt, new Date())) {
    const [note] = await db
      .insert(pendingNotes)
      .values({ userId: user.id, text: body.trim() })
      .returning({ id: pendingNotes.id });
    console.warn("[whatsapp] reply window closed; stored as pending note", {
      to: maskWaId(toWaId),
      pendingNoteId: note.id,
    });
    return { status: "queued", pendingNoteId: note.id, reason: "reply_window_closed" };
  }

  const messageIds: string[] = [];
  for (const chunk of chunks) {
    const res = (await postMessages({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toWaId,
      type: "text",
      text: { body: chunk, preview_url: false },
    })) as { messages?: { id?: string }[] } | null;
    const id = res?.messages?.[0]?.id;
    if (id) messageIds.push(id);
  }
  return { status: "sent", messageIds };
}

/** sendText by user id (for background jobs that only know the user id). */
export async function sendTextToUser(userId: string, body: string): Promise<SendResult> {
  const [user] = await getDb().select({ waId: users.waId }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new Error("No user row for reply");
  return sendText(user.waId, body);
}

/** Marks an inbound message as read (blue ticks). */
export async function markAsRead(waMessageId: string): Promise<void> {
  await postMessages({ messaging_product: "whatsapp", status: "read", message_id: waMessageId });
}

/**
 * Returns `text` plus up to 3 undelivered pending notes (oldest first) under a
 * "—" line, and marks those notes delivered. Use for every reply.
 *
 * Claiming is a single UPDATE … RETURNING so two concurrent callers can never
 * both deliver the same note.
 */
export async function appendPendingNotes(userId: string, text: string): Promise<string> {
  await queueTestingModeWarning(userId);

  const db = getDb();
  const oldestUndelivered = db
    .select({ id: pendingNotes.id })
    .from(pendingNotes)
    .where(and(eq(pendingNotes.userId, userId), isNull(pendingNotes.deliveredAt)))
    .orderBy(asc(pendingNotes.createdAt))
    .limit(MAX_PENDING_NOTES_PER_REPLY);

  const claimed = await db
    .update(pendingNotes)
    .set({ deliveredAt: new Date() })
    .where(
      and(
        eq(pendingNotes.userId, userId),
        isNull(pendingNotes.deliveredAt),
        inArray(pendingNotes.id, oldestUndelivered),
      ),
    )
    .returning({ text: pendingNotes.text, createdAt: pendingNotes.createdAt });

  claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  return formatWithPendingNotes(
    text,
    claimed.map((n) => n.text),
  );
}
