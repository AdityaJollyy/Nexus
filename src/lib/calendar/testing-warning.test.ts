import { describe, expect, it } from "vitest";
import { shouldWarnTestingExpiry } from "./testing-warning";

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-12T10:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const base = { testingMode: true, status: "active" as const, connectedAt: ago(6 * DAY + 1), lastWarnedAt: null, now };

describe("shouldWarnTestingExpiry", () => {
  it("warns once the connection is more than 6 days old", () => {
    expect(shouldWarnTestingExpiry(base)).toBe(true);
    expect(shouldWarnTestingExpiry({ ...base, connectedAt: ago(6 * DAY) })).toBe(false);
    expect(shouldWarnTestingExpiry({ ...base, connectedAt: ago(DAY) })).toBe(false);
  });

  it("warns at most once a day", () => {
    expect(shouldWarnTestingExpiry({ ...base, lastWarnedAt: ago(23 * 60 * 60 * 1000) })).toBe(false);
    expect(shouldWarnTestingExpiry({ ...base, lastWarnedAt: ago(DAY) })).toBe(true);
  });

  it("never warns outside testing mode or without an active connection", () => {
    expect(shouldWarnTestingExpiry({ ...base, testingMode: false })).toBe(false);
    expect(shouldWarnTestingExpiry({ ...base, status: "revoked" })).toBe(false);
    expect(shouldWarnTestingExpiry({ ...base, status: null })).toBe(false);
    expect(shouldWarnTestingExpiry({ ...base, connectedAt: null })).toBe(false);
  });
});
