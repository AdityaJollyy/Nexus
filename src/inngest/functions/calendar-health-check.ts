import { eq } from "drizzle-orm";
import { cron } from "inngest";
import { CalendarDisconnectedError, getAccessToken } from "@/lib/calendar/client";
import { getDb } from "@/lib/db/client";
import { googleConnections, pendingNotes } from "@/lib/db/schema";
import { inngest } from "../client";

export const DISCONNECTED_NOTE = "⚠️ Your Google Calendar got disconnected. Send 'connect calendar' to reconnect.";

/**
 * Daily: refreshes every active connection's token. That keeps the refresh
 * token in use, and spots revoked grants before a reminder needs them.
 */
export const calendarHealthCheck = inngest.createFunction(
  { id: "calendar-health-check", triggers: [cron("TZ=Asia/Kolkata 0 9 * * *")], retries: 2 },
  async ({ step }) => {
    // System job: lists connection owners across users; every per-user query below filters by user_id.
    const userIds = await step.run("list-active-connections", async () => {
      const rows = await getDb()
        .select({ userId: googleConnections.userId })
        .from(googleConnections)
        .where(eq(googleConnections.status, "active"));
      return rows.map((r) => r.userId);
    });

    const results: Record<string, string> = {};
    for (const userId of userIds) {
      // forceRefresh: a still-valid cached access token would hide a revoked grant.
      results[userId] = await step.run(`check-${userId}`, async () => {
        try {
          await getAccessToken(userId, { forceRefresh: true });
          return "ok";
        } catch (err) {
          if (err instanceof CalendarDisconnectedError) {
            await getDb().insert(pendingNotes).values({ userId, text: DISCONNECTED_NOTE });
            return "revoked";
          }
          // Transient (network / 5xx): report it, keep checking the others.
          return `error: ${err instanceof Error ? err.message.slice(0, 200) : "unknown"}`;
        }
      });
    }
    return results;
  },
);
