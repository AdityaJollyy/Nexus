import { describe, expect, it } from "vitest";
import { describeGoogleError, isInvalidGrant, needsRefresh, REFRESH_MARGIN_MS } from "./client";

describe("needsRefresh", () => {
  const now = new Date("2026-12-12T10:00:00Z");
  const inMs = (ms: number) => new Date(now.getTime() + ms);

  it("refreshes when there is no expiry or it is invalid", () => {
    expect(needsRefresh(null, now)).toBe(true);
    expect(needsRefresh(new Date(Number.NaN), now)).toBe(true);
  });

  it("refreshes when expiring within 2 minutes or already expired", () => {
    expect(REFRESH_MARGIN_MS).toBe(120_000);
    expect(needsRefresh(inMs(119_999), now)).toBe(true);
    expect(needsRefresh(inMs(0), now)).toBe(true);
    expect(needsRefresh(inMs(-60_000), now)).toBe(true);
  });

  it("keeps a token with 2 minutes or more left", () => {
    expect(needsRefresh(inMs(120_000), now)).toBe(false);
    expect(needsRefresh(inMs(3_600_000), now)).toBe(false);
  });
});

describe("isInvalidGrant (refresh error classification)", () => {
  it("classifies Google's invalid_grant response as disconnected", () => {
    const err = Object.assign(new Error("invalid_grant"), {
      response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } },
    });
    expect(isInvalidGrant(err)).toBe(true);
  });

  it("recognises invalid_grant in the message alone", () => {
    expect(isInvalidGrant(new Error('{"error":"invalid_grant","error_description":"ReAuth required"}'))).toBe(true);
  });

  it("does not treat other failures as disconnected", () => {
    const serverError = Object.assign(new Error("Internal error"), {
      response: { status: 500, data: { error: "internal_failure" } },
    });
    expect(isInvalidGrant(serverError)).toBe(false);
    expect(isInvalidGrant(new Error("ETIMEDOUT"))).toBe(false);
    expect(isInvalidGrant(Object.assign(new Error("bad"), { response: { data: { error: "invalid_client" } } }))).toBe(
      false,
    );
    expect(isInvalidGrant(null)).toBe(false);
    expect(isInvalidGrant("invalid_grant")).toBe(false);
  });
});

describe("describeGoogleError", () => {
  it("uses Google's error fields and never the request config", () => {
    const err = Object.assign(new Error("invalid_grant"), {
      config: { data: "refresh_token=1//SECRET&client_secret=SHHH" },
      response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } },
    });
    const text = describeGoogleError(err);
    expect(text).toBe("HTTP 400 invalid_grant: Token has been expired or revoked.");
    expect(text).not.toMatch(/SECRET|SHHH/);
  });

  it("falls back to name and message", () => {
    expect(describeGoogleError(new TypeError("fetch failed"))).toBe("TypeError: fetch failed");
    expect(describeGoogleError(undefined)).toBe("unknown error");
  });
});
