import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt, TokenDecryptionError } from "./crypto";

const key = randomBytes(32);

function swapPart(payload: string, index: number, mutate: (b: Buffer) => Buffer): string {
  const parts = payload.split(".");
  parts[index] = mutate(Buffer.from(parts[index], "base64")).toString("base64");
  return parts.join(".");
}

const flipFirstBit = (b: Buffer) => {
  const c = Buffer.from(b);
  c[0] ^= 1;
  return c;
};

describe("token crypto (AES-256-GCM)", () => {
  it("round-trips", () => {
    const secret = "1//0g-refresh-token_ünïcødé";
    expect(decrypt(encrypt(secret, key), key)).toBe(secret);
    expect(decrypt(encrypt("", key), key)).toBe("");
  });

  it("uses the format base64(iv).base64(tag).base64(ciphertext)", () => {
    const [iv, tag, ct] = encrypt("hello", key).split(".");
    expect(Buffer.from(iv, "base64")).toHaveLength(12);
    expect(Buffer.from(tag, "base64")).toHaveLength(16);
    expect(Buffer.from(ct, "base64")).toHaveLength(5);
  });

  it("uses a different IV each time", () => {
    const a = encrypt("same", key);
    const b = encrypt("same", key);
    expect(a.split(".")[0]).not.toBe(b.split(".")[0]);
    expect(a).not.toBe(b);
  });

  it("detects tampering with ciphertext, tag or IV", () => {
    const payload = encrypt("refresh-token", key);
    for (const i of [0, 1, 2]) {
      expect(() => decrypt(swapPart(payload, i, flipFirstBit), key)).toThrow(TokenDecryptionError);
    }
  });

  it("rejects the wrong key", () => {
    expect(() => decrypt(encrypt("x", key), randomBytes(32))).toThrow(TokenDecryptionError);
  });

  it("rejects malformed payloads without echoing them", () => {
    for (const bad of ["", "abc", "a.b", "a.b.c.d", "!!.??.**"]) {
      expect(() => decrypt(bad, key)).toThrow(TokenDecryptionError);
    }
    try {
      decrypt("secret-looking.value.here", key);
    } catch (e) {
      expect((e as Error).message).not.toContain("secret-looking");
    }
  });

  it("refuses keys that are not 32 bytes", () => {
    expect(() => encrypt("x", randomBytes(16))).toThrow(/32 bytes/);
  });
});
