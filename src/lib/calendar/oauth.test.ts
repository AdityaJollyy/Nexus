import { describe, expect, it } from "vitest";
import { CALENDAR_EVENTS_SCOPE, hasCalendarScope, statesMatch } from "./oauth";

describe("statesMatch", () => {
  const state = "Zq3x9-abcDEF_0123456789abcdefghijklmnopqrstu";

  it("matches identical states", () => {
    expect(statesMatch(state, state)).toBe(true);
  });

  it("rejects different states, including different lengths", () => {
    expect(statesMatch(state, `${state.slice(0, -1)}v`)).toBe(false);
    expect(statesMatch(state, state.slice(1))).toBe(false);
    expect(statesMatch(state, `${state}x`)).toBe(false);
  });

  it("rejects missing or empty values on either side", () => {
    expect(statesMatch(null, state)).toBe(false);
    expect(statesMatch(state, undefined)).toBe(false);
    expect(statesMatch("", "")).toBe(false);
    expect(statesMatch(null, null)).toBe(false);
  });
});

describe("hasCalendarScope", () => {
  it("finds calendar.events in Google's space-delimited scope string", () => {
    expect(
      hasCalendarScope(`openid https://www.googleapis.com/auth/userinfo.email ${CALENDAR_EVENTS_SCOPE}`),
    ).toBe(true);
  });

  it("is false when the user unticked calendar access", () => {
    expect(hasCalendarScope("openid https://www.googleapis.com/auth/userinfo.email")).toBe(false);
    expect(hasCalendarScope(undefined)).toBe(false);
    expect(hasCalendarScope("")).toBe(false);
  });

  it("does not accept a lookalike or broader-sounding scope string", () => {
    expect(hasCalendarScope(`${CALENDAR_EVENTS_SCOPE}.readonly`)).toBe(false);
  });
});
