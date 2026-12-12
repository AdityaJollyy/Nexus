import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "@/lib/env";

/**
 * AES-256-GCM for OAuth tokens at rest.
 * Format: base64(iv).base64(tag).base64(ciphertext), with a fresh random 12-byte IV per call.
 */

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

/** Deliberately vague: never says which part failed or echoes the input. */
export class TokenDecryptionError extends Error {
  constructor() {
    super("Encrypted token is malformed or was tampered with");
    this.name = "TokenDecryptionError";
  }
}

function defaultKey(): Buffer {
  return Buffer.from(env.TOKEN_ENCRYPTION_KEY, "base64");
}

function checkKey(key: Buffer): void {
  if (key.length !== KEY_BYTES) throw new Error("Encryption key must be 32 bytes");
}

export function encrypt(plaintext: string, key: Buffer = defaultKey()): string {
  checkKey(key);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((b) => b.toString("base64")).join(".");
}

export function decrypt(payload: string, key: Buffer = defaultKey()): string {
  checkKey(key);
  const parts = payload.split(".");
  if (parts.length !== 3) throw new TokenDecryptionError();
  const [iv, tag, ciphertext] = parts.map((p) => Buffer.from(p, "base64"));
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new TokenDecryptionError();

  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch {
    throw new TokenDecryptionError();
  }
}
