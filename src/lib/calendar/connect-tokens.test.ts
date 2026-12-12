import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CONNECT_TOKEN_TTL_MS,
  connectTokenExpiresAt,
  generateRawConnectToken,
  hashConnectToken,
  isConnectTokenUsable,
  isWellFormedConnectToken,
} from "./connect-tokens";

describe("connect token generation and hashing", () => {
  it("generates 32 random bytes as 43-char base64url", () => {
    const t = generateRawConnectToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(t, "base64url")).toHaveLength(32);
    expect(generateRawConnectToken()).not.toBe(t);
  });

  it("hashes with sha256 hex, deterministically, never returning the raw token", () => {
    const t = generateRawConnectToken();
    const h = hashConnectToken(t);
    expect(h).toBe(createHash("sha256").update(t).digest("hex"));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashConnectToken(t)).toBe(h);
    expect(h).not.toContain(t);
    expect(hashConnectToken(generateRawConnectToken())).not.toBe(h);
  });

  it("accepts only well-formed tokens", () => {
    expect(isWellFormedConnectToken(generateRawConnectToken())).toBe(true);
    for (const bad of [undefined, null, 42, "", "short", "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}/`]) {
      expect(isWellFormedConnectToken(bad)).toBe(false);
    }
  });
});

describe("connect token expiry", () => {
  afterEach(() => vi.useRealTimers());

  it("expires 10 minutes after creation", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    expect(connectTokenExpiresAt(now).toISOString()).toBe("2026-12-12T10:10:00.000Z");
    expect(CONNECT_TOKEN_TTL_MS).toBe(600_000);
  });

  it("is usable until expiry, then not (mocked clock)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T10:00:00Z"));
    const row = { usedAt: null, expiresAt: connectTokenExpiresAt(new Date()) };

    vi.advanceTimersByTime(9 * 60 * 1000 + 59_000);
    expect(isConnectTokenUsable(row, new Date())).toBe(true);

    vi.advanceTimersByTime(1000); // exactly at expires_at
    expect(isConnectTokenUsable(row, new Date())).toBe(false);

    vi.advanceTimersByTime(60_000);
    expect(isConnectTokenUsable(row, new Date())).toBe(false);
  });

  it("is not usable once used, even before expiry", () => {
    const now = new Date("2026-12-12T10:00:00Z");
    const row = { usedAt: new Date("2026-12-12T10:01:00Z"), expiresAt: connectTokenExpiresAt(now) };
    expect(isConnectTokenUsable(row, new Date("2026-12-12T10:02:00Z"))).toBe(false);
  });
});
