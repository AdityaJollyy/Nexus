/** Pure helpers for Calendar event bodies and user-facing time formatting. */

export const EVENT_DURATION_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type ReminderForEvent = {
  id: string;
  title: string;
  notes: string | null;
  startAt: Date;
  allDay: boolean;
  timezone: string;
};

type EventTime = { dateTime: string; timeZone: string } | { date: string };

export type CalendarEventBody = {
  id: string;
  summary: string;
  description: string;
  start: EventTime;
  end: EventTime;
  reminders: { useDefault: false; overrides: { method: "popup"; minutes: number }[] };
};

/**
 * A UUID without dashes is lowercase hex, which is valid base32hex (Calendar's
 * event id alphabet). Using it as the event id makes retries idempotent: a
 * second insert answers 409 instead of creating a duplicate.
 */
export function eventIdForReminder(reminderId: string): string {
  return reminderId.replace(/-/g, "").toLowerCase();
}

/** RFC 3339 in UTC without milliseconds, e.g. "2026-12-19T12:30:00Z". */
function toRfc3339(d: Date): string {
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Calendar date (YYYY-MM-DD) of `d` as seen in `timeZone`. */
export function localDate(d: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

function nextDate(isoDate: string): string {
  const t = Date.parse(`${isoDate}T00:00:00Z`) + DAY_MS;
  return new Date(t).toISOString().slice(0, 10);
}

export function buildEventBody(reminder: ReminderForEvent): CalendarEventBody {
  const notes = reminder.notes?.trim();
  const base = {
    id: eventIdForReminder(reminder.id),
    summary: reminder.title,
    description: notes ? `${notes}\n\nCreated by Nexus` : "Created by Nexus",
    reminders: {
      useDefault: false as const,
      overrides: [
        { method: "popup" as const, minutes: 10 },
        { method: "popup" as const, minutes: 0 },
      ],
    },
  };

  if (reminder.allDay) {
    // All-day events use dates; Google's end date is exclusive.
    const day = localDate(reminder.startAt, reminder.timezone);
    return { ...base, start: { date: day }, end: { date: nextDate(day) } };
  }

  const end = new Date(reminder.startAt.getTime() + EVENT_DURATION_MS);
  return {
    ...base,
    start: { dateTime: toRfc3339(reminder.startAt), timeZone: reminder.timezone },
    end: { dateTime: toRfc3339(end), timeZone: reminder.timezone },
  };
}

/** "Fri 19 Dec, 6:00 PM" (or "Fri 19 Dec" for all-day) in the given time zone. */
export function formatReminderTime(startAt: Date, timeZone: string, allDay: boolean): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(startAt);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";

  const day = `${get("weekday")} ${get("day")} ${get("month")}`;
  if (allDay) return day;
  return `${day}, ${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()}`;
}

/** "12 Dec 2026" in the given time zone. */
export function formatDate(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", year: "numeric" }).format(d);
}
