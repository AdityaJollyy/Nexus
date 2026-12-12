import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { googleConnections, pendingNotes } from "@/lib/db/schema";
import { env } from "@/lib/env";

/**
 * In Google's "Testing" publishing status, refresh tokens die after 7 days.
 * From day 6 we nudge the user (at most once a day) to reconnect.
 */

export const TESTING_WARNING_TEXT =
  "⚠️ Calendar access expires within a day (Google testing mode). Send 'connect calendar' to renew.";
export const TESTING_WARNING_AFTER_MS = 6 * 24 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function shouldWarnTestingExpiry(args: {
  testingMode: boolean;
  status: "active" | "revoked" | null;
  connectedAt: Date | null;
  lastWarnedAt: Date | null;
  now: Date;
}): boolean {
  const { testingMode, status, connectedAt, lastWarnedAt, now } = args;
  if (!testingMode || status !== "active" || !connectedAt) return false;
  if (now.getTime() - connectedAt.getTime() <= TESTING_WARNING_AFTER_MS) return false;
  if (lastWarnedAt && now.getTime() - lastWarnedAt.getTime() < ONE_DAY_MS) return false;
  return true;
}

/**
 * Queues the testing-mode warning as a pending note when due. "Last warned" is
 * the newest pending note with the exact warning text, so no extra state is needed.
 */
export async function queueTestingModeWarning(userId: string, now: Date = new Date()): Promise<void> {
  if (!env.GOOGLE_OAUTH_TESTING) return;
  const db = getDb();

  const [conn] = await db
    .select({ status: googleConnections.status, connectedAt: googleConnections.connectedAt })
    .from(googleConnections)
    .where(eq(googleConnections.userId, userId))
    .limit(1);
  if (!conn) return;

  const [last] = await db
    .select({ createdAt: pendingNotes.createdAt })
    .from(pendingNotes)
    .where(and(eq(pendingNotes.userId, userId), eq(pendingNotes.text, TESTING_WARNING_TEXT)))
    .orderBy(desc(pendingNotes.createdAt))
    .limit(1);

  const due = shouldWarnTestingExpiry({
    testingMode: true,
    status: conn.status,
    connectedAt: conn.connectedAt,
    lastWarnedAt: last?.createdAt ?? null,
    now,
  });
  if (due) await db.insert(pendingNotes).values({ userId, text: TESTING_WARNING_TEXT });
}
