import { Inngest, eventType } from "inngest";
import { z } from "zod";

/**
 * Keys and mode are read by the Inngest SDK itself from its own env vars
 * (INNGEST_EVENT_KEY, INNGEST_SIGNING_KEY, INNGEST_DEV). They are not passed
 * through `env` because the client is built at import time and app env is
 * validated lazily.
 */
export const inngest = new Inngest({ id: "nexus" });

export const messageReceived = eventType("whatsapp/message.received", {
  schema: z.object({
    inboundMessageId: z.uuid(),
    userId: z.uuid(),
  }),
});

/** A reminders row in status pending_calendar is ready to be put on Google Calendar. */
export const reminderCreated = eventType("reminder/created", {
  schema: z.object({
    reminderId: z.uuid(),
    userId: z.uuid(), // every query on user data filters by user_id
  }),
});

/** The user just finished the Google OAuth flow. */
export const calendarConnected = eventType("calendar/connected", {
  schema: z.object({
    userId: z.uuid(),
  }),
});
