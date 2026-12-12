import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { googleConnections } from "@/lib/db/schema";
import { decrypt, encrypt, TokenDecryptionError } from "./crypto";
import { buildEventBody, type ReminderForEvent } from "./event";
import { createOAuthClient } from "./oauth";

const CALENDAR_BASE_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const REQUEST_TIMEOUT_MS = 15_000;
export const REFRESH_MARGIN_MS = 2 * 60 * 1000;

/** The user's Google connection is missing, revoked, or Google rejected the refresh token. */
export class CalendarDisconnectedError extends Error {
  constructor(reason = "Google Calendar is not connected") {
    super(reason);
    this.name = "CalendarDisconnectedError";
  }
}

/** Non-2xx from the Calendar API. Carries Google's error message only. */
export class CalendarApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly googleMessage: string,
  ) {
    super(`Google Calendar API error (HTTP ${httpStatus}): ${googleMessage}`);
    this.name = "CalendarApiError";
  }
}

/** True if there is no usable access token or it expires within the margin. */
export function needsRefresh(expiresAt: Date | null, now: Date, marginMs: number = REFRESH_MARGIN_MS): boolean {
  if (!expiresAt || Number.isNaN(expiresAt.getTime())) return true;
  return expiresAt.getTime() - now.getTime() < marginMs;
}

type ErrorShape = {
  message?: unknown;
  response?: { status?: unknown; data?: { error?: unknown; error_description?: unknown } };
};

/** Google's token endpoint answers `{"error":"invalid_grant"}` when the refresh token is revoked or expired. */
export function isInvalidGrant(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as ErrorShape;
  if (e.response?.data?.error === "invalid_grant") return true;
  return typeof e.message === "string" && /\binvalid_grant\b/.test(e.message);
}

/**
 * Short, secret-free description of an error from google-auth-library / gaxios.
 * Never stringify those errors whole: their `config` holds the request body
 * (refresh token, client secret, auth code).
 */
export function describeGoogleError(err: unknown): string {
  if (!err || typeof err !== "object") return "unknown error";
  const e = err as ErrorShape & { name?: unknown };
  const data = e.response?.data;
  if (typeof data?.error === "string") {
    const desc = typeof data.error_description === "string" ? `: ${data.error_description}` : "";
    const status = typeof e.response?.status === "number" ? `HTTP ${e.response.status} ` : "";
    return `${status}${data.error}${desc}`.slice(0, 300);
  }
  const name = typeof e.name === "string" ? e.name : "Error";
  const message = typeof e.message === "string" ? e.message : "";
  return `${name}: ${message}`.slice(0, 300);
}

async function markRevoked(userId: string, reason: string): Promise<void> {
  await getDb()
    .update(googleConnections)
    .set({ status: "revoked", revokedReason: reason.slice(0, 500) })
    .where(eq(googleConnections.userId, userId));
}

/**
 * Returns a valid access token, refreshing it when it expires within 2 minutes
 * (or always, with `forceRefresh`). Throws CalendarDisconnectedError when there
 * is no active connection or Google rejects the refresh token.
 */
export async function getAccessToken(userId: string, opts: { forceRefresh?: boolean } = {}): Promise<string> {
  const db = getDb();
  const [conn] = await db.select().from(googleConnections).where(eq(googleConnections.userId, userId)).limit(1);
  if (!conn || conn.status !== "active") throw new CalendarDisconnectedError();

  const now = new Date();
  if (!opts.forceRefresh && conn.accessTokenEnc && !needsRefresh(conn.accessTokenExpiresAt, now)) {
    try {
      return decrypt(conn.accessTokenEnc);
    } catch (err) {
      if (!(err instanceof TokenDecryptionError)) throw err;
      // Unreadable cached access token: fall through and refresh.
    }
  }

  let refreshToken: string;
  try {
    refreshToken = decrypt(conn.refreshTokenEnc);
  } catch (err) {
    if (!(err instanceof TokenDecryptionError)) throw err;
    await markRevoked(userId, "stored refresh token could not be decrypted");
    throw new CalendarDisconnectedError("Stored Google credentials are unreadable");
  }

  const client = createOAuthClient();
  client.setCredentials({ refresh_token: refreshToken });
  let credentials;
  try {
    ({ credentials } = await client.refreshAccessToken());
  } catch (err) {
    const reason = describeGoogleError(err);
    if (isInvalidGrant(err)) {
      await markRevoked(userId, reason);
      throw new CalendarDisconnectedError(`Google rejected the refresh token (${reason})`);
    }
    throw new Error(`Google token refresh failed: ${reason}`);
  }

  const accessToken = credentials.access_token;
  if (!accessToken) throw new Error("Google token refresh returned no access token");

  await db
    .update(googleConnections)
    .set({
      accessTokenEnc: encrypt(accessToken),
      accessTokenExpiresAt: credentials.expiry_date ? new Date(credentials.expiry_date) : null,
      lastRefreshedAt: new Date(),
      // Google normally keeps the same refresh token, but store a rotated one if sent.
      ...(credentials.refresh_token && credentials.refresh_token !== refreshToken
        ? { refreshTokenEnc: encrypt(credentials.refresh_token) }
        : {}),
    })
    .where(and(eq(googleConnections.userId, userId), eq(googleConnections.status, "active")));

  return accessToken;
}

/** Calls the Calendar API; on 401 refreshes the token once and retries. */
async function calendarRequest(userId: string, method: string, path: string, body?: unknown): Promise<Response> {
  const send = (token: string) =>
    fetch(`${CALENDAR_BASE_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  const res = await send(await getAccessToken(userId));
  if (res.status !== 401) return res;
  return send(await getAccessToken(userId, { forceRefresh: true }));
}

async function googleErrorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
  const message = body?.error?.message;
  return typeof message === "string" ? message.slice(0, 500) : res.statusText || "no error message";
}

/** Creates the event on the user's primary calendar. Idempotent per reminder id. Returns the event id. */
export async function createEvent(userId: string, reminder: ReminderForEvent): Promise<string> {
  const body = buildEventBody(reminder);
  const res = await calendarRequest(userId, "POST", "", body);
  if (res.status === 409) return body.id; // already created by an earlier attempt
  if (!res.ok) throw new CalendarApiError(res.status, await googleErrorMessage(res));
  const created = (await res.json().catch(() => null)) as { id?: unknown } | null;
  return typeof created?.id === "string" ? created.id : body.id;
}

/** Deletes an event. Already-deleted (404/410) counts as success. */
export async function deleteEvent(userId: string, eventId: string): Promise<void> {
  const res = await calendarRequest(userId, "DELETE", `/${encodeURIComponent(eventId)}`);
  if (res.ok || res.status === 404 || res.status === 410) return;
  throw new CalendarApiError(res.status, await googleErrorMessage(res));
}

/**
 * Revokes Nexus's grant at Google and deletes the connection row.
 * Returns false if there was no connection. A token Google already considers
 * invalid (HTTP 400) still counts as revoked.
 */
export async function revoke(userId: string): Promise<boolean> {
  const db = getDb();
  const [conn] = await db
    .select({ refreshTokenEnc: googleConnections.refreshTokenEnc })
    .from(googleConnections)
    .where(eq(googleConnections.userId, userId))
    .limit(1);
  if (!conn) return false;

  let refreshToken: string | null = null;
  try {
    refreshToken = decrypt(conn.refreshTokenEnc);
  } catch (err) {
    if (!(err instanceof TokenDecryptionError)) throw err;
  }

  if (refreshToken) {
    const res = await fetch(REVOKE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refreshToken }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok && res.status !== 400) {
      throw new Error(`Google token revocation failed (HTTP ${res.status})`);
    }
  }

  await db.delete(googleConnections).where(eq(googleConnections.userId, userId));
  return true;
}
