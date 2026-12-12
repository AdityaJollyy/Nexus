import { describe, expect, it } from "vitest";
import { buildEventBody, eventIdForReminder, formatDate, formatReminderTime, localDate } from "./event";

const IST = "Asia/Kolkata";
const base = {
  id: "3F2504E0-4F89-11D3-9A0C-0305E82C3301",
  title: "Call mom",
  notes: null,
  timezone: IST,
};

describe("eventIdForReminder", () => {
  it("strips dashes and lowercases, giving a valid base32hex id", () => {
    const id = eventIdForReminder(base.id);
    expect(id).toBe("3f2504e04f8911d39a0c0305e82c3301");
    expect(id).toMatch(/^[0-9a-v]{5,1024}$/);
  });
});

describe("buildEventBody", () => {
  it("builds a 30-minute timed event in IST", () => {
    // 18:00 IST = 12:30 UTC
    const body = buildEventBody({ ...base, startAt: new Date("2026-12-19T12:30:00Z"), allDay: false });
    expect(body).toEqual({
      id: "3f2504e04f8911d39a0c0305e82c3301",
      summary: "Call mom",
      description: "Created by Nexus",
      start: { dateTime: "2026-12-19T12:30:00Z", timeZone: IST },
      end: { dateTime: "2026-12-19T13:00:00Z", timeZone: IST },
      reminders: {
        useDefault: false,
        overrides: [
          { method: "popup", minutes: 10 },
          { method: "popup", minutes: 0 },
        ],
      },
    });
  });

  it("appends the Nexus footer to notes", () => {
    const body = buildEventBody({ ...base, notes: "Ask about Sunday", startAt: new Date(), allDay: false });
    expect(body.description).toBe("Ask about Sunday\n\nCreated by Nexus");
  });

  it("builds an all-day event on the IST calendar date, with an exclusive end date", () => {
    // 2026-12-19T20:00Z is already 20 Dec, 01:30 in IST.
    const body = buildEventBody({ ...base, startAt: new Date("2026-12-19T20:00:00Z"), allDay: true });
    expect(body.start).toEqual({ date: "2026-12-20" });
    expect(body.end).toEqual({ date: "2026-12-21" });
    expect(body.reminders.useDefault).toBe(false);
  });

  it("rolls all-day end dates across month and year ends", () => {
    const body = buildEventBody({ ...base, startAt: new Date("2026-12-31T05:00:00Z"), allDay: true });
    expect(body.start).toEqual({ date: "2026-12-31" });
    expect(body.end).toEqual({ date: "2027-01-01" });
  });
});

describe("formatting", () => {
  it("formats a timed reminder like 'Sat 19 Dec, 6:00 PM' in IST", () => {
    expect(formatReminderTime(new Date("2026-12-19T12:30:00Z"), IST, false)).toBe("Sat 19 Dec, 6:00 PM");
    expect(formatReminderTime(new Date("2026-12-19T03:35:00Z"), IST, false)).toBe("Sat 19 Dec, 9:05 AM");
  });

  it("formats an all-day reminder without a time", () => {
    expect(formatReminderTime(new Date("2026-12-19T20:00:00Z"), IST, true)).toBe("Sun 20 Dec");
  });

  it("formats dates and local dates in the given zone", () => {
    expect(formatDate(new Date("2026-12-12T20:00:00Z"), IST)).toBe("13 Dec 2026");
    expect(localDate(new Date("2026-12-12T20:00:00Z"), IST)).toBe("2026-12-13");
    expect(localDate(new Date("2026-12-12T20:00:00Z"), "UTC")).toBe("2026-12-12");
  });
});
