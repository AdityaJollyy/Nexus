import { lookup } from "node:dns/promises";
import http, { type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, type LookupFunction } from "node:net";
import { pipeline, type Readable } from "node:stream";
import zlib from "node:zlib";
import { isBlockedAddress } from "./ip";

/**
 * Fetches a user-supplied URL without letting it reach internal addresses.
 *
 * - http/https only, ports 80/443 only, no credentials in the URL.
 * - Every hostname is resolved (all addresses); if ANY address is private,
 *   loopback, link-local, CGNAT, multicast, reserved (or an IPv6 form of one),
 *   the fetch is refused.
 * - The connection is pinned to the address that was checked, so a second DNS
 *   answer (rebinding) cannot change where we connect.
 * - Redirects are followed manually (max 3) and every hop is re-checked.
 * - 10s overall deadline; the body is cut off after 3 MB (decompressed).
 */

export const MAX_REDIRECTS = 3;
export const TIMEOUT_MS = 10_000;
export const MAX_BYTES = 3 * 1024 * 1024;
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const ALLOWED_PORTS = new Set(["80", "443"]);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export type SafeFetchErrorCode = "invalid_url" | "blocked" | "dns" | "too_many_redirects" | "timeout" | "network";

/** Messages never contain the URL or resolved addresses. */
export class SafeFetchError extends Error {
  constructor(
    readonly code: SafeFetchErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

export type HopRequest = {
  url: URL;
  /** Pre-validated address the connection must use. */
  address: string;
  family: 4 | 6;
  headers: Record<string, string>;
  signal: AbortSignal;
  maxBytes: number;
};

export type HopResponse = {
  status: number;
  headers: IncomingHttpHeaders;
  /** Absent for redirects (the body is not read). */
  body?: Buffer;
  truncated?: boolean;
};

/** Performs one HTTP request to a pinned address. Injectable for tests. */
export type Transport = (req: HopRequest) => Promise<HopResponse>;

export type SafeResponse = {
  /** Final URL after redirects. */
  url: string;
  status: number;
  contentType: string | null;
  body: Buffer;
  truncated: boolean;
};

export type SafeFetchOptions = {
  transport?: Transport;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
};

function parseUrl(input: string | URL, base?: URL): URL {
  try {
    return new URL(input, base);
  } catch {
    throw new SafeFetchError("invalid_url", "Not a valid URL");
  }
}

/** Static checks that need no network: scheme, port, credentials. */
export function checkUrlShape(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SafeFetchError("blocked", "Only http and https URLs are allowed");
  }
  const port = url.port || (url.protocol === "http:" ? "80" : "443");
  if (!ALLOWED_PORTS.has(port)) throw new SafeFetchError("blocked", "Only ports 80 and 443 are allowed");
  if (url.username || url.password) throw new SafeFetchError("blocked", "URLs with credentials are not allowed");
}

function withDeadline<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new SafeFetchError("timeout", "Timed out"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new SafeFetchError("timeout", "Timed out"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/**
 * Validates the URL and resolves its host to an address that is safe to
 * connect to. Throws SafeFetchError("blocked") if any resolved address is not public.
 */
export async function resolvePublicAddress(url: URL, signal?: AbortSignal): Promise<{ address: string; family: 4 | 6 }> {
  checkUrlShape(url);

  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new SafeFetchError("invalid_url", "URL has no host");

  const literal = isIP(host);
  if (literal) {
    if (isBlockedAddress(host)) throw new SafeFetchError("blocked", "Address is not public");
    return { address: host, family: literal as 4 | 6 };
  }

  const lowered = host.toLowerCase().replace(/\.$/, "");
  if (lowered === "localhost" || lowered.endsWith(".localhost")) {
    throw new SafeFetchError("blocked", "Address is not public");
  }

  let addresses: { address: string; family: number }[];
  try {
    const pending = lookup(host, { all: true });
    addresses = signal ? await withDeadline(pending, signal) : await pending;
  } catch (err) {
    if (err instanceof SafeFetchError) throw err;
    throw new SafeFetchError("dns", "Could not resolve host");
  }
  if (addresses.length === 0) throw new SafeFetchError("dns", "Could not resolve host");
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new SafeFetchError("blocked", "Address is not public");
  }
  const first = addresses[0];
  return { address: first.address, family: first.family === 6 ? 6 : 4 };
}

/**
 * Reads at most `maxBytes` of a (possibly gzip/br/deflate-encoded) body.
 * The limit applies to decompressed bytes, so a compression bomb is cut off too.
 */
export async function readLimited(
  res: Readable,
  contentEncoding: string | undefined,
  maxBytes: number,
): Promise<{ body: Buffer; truncated: boolean }> {
  const encoding = (contentEncoding ?? "").trim().toLowerCase();
  const decoder =
    encoding === "gzip" || encoding === "x-gzip"
      ? zlib.createGunzip()
      : encoding === "br"
        ? zlib.createBrotliDecompress()
        : encoding === "deflate"
          ? zlib.createInflate()
          : null;
  const stream: Readable = decoder ? pipeline(res, decoder, () => {}) : res;

  const chunks: Buffer[] = [];
  let total = 0;
  let truncated = false;
  try {
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      const room = maxBytes - total;
      if (buf.length >= room) {
        // Reaching the limit counts as truncated, even if the body was exactly maxBytes.
        chunks.push(buf.subarray(0, room));
        total += room;
        truncated = true;
        break;
      }
      chunks.push(buf);
      total += buf.length;
    }
  } finally {
    res.destroy();
    stream.destroy();
  }
  return { body: Buffer.concat(chunks, total), truncated };
}

/** Default transport: node:http(s) with the connection pinned to the checked address. */
export const nodeTransport: Transport = ({ url, address, family, headers, signal, maxBytes }) =>
  new Promise<HopResponse>((resolve, reject) => {
    const pinnedLookup: LookupFunction = (_hostname, options, callback) => {
      if (options.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    };
    const mod = url.protocol === "https:" ? https : http;
    const req = mod.request(
      url,
      { method: "GET", headers, signal, agent: false, lookup: pinnedLookup },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 0;
        if (REDIRECT_STATUSES.has(status)) {
          res.destroy();
          resolve({ status, headers: res.headers });
          return;
        }
        readLimited(res, res.headers["content-encoding"], maxBytes).then(
          ({ body, truncated }) => resolve({ status, headers: res.headers, body, truncated }),
          reject,
        );
      },
    );
    req.on("error", reject);
    req.end();
  });

const REQUEST_HEADERS: Record<string, string> = {
  "User-Agent": USER_AGENT,
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
};

export async function safeFetch(input: string | URL, options: SafeFetchOptions = {}): Promise<SafeResponse> {
  const transport = options.transport ?? nodeTransport;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const signal = AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS);

  let url = parseUrl(input);
  for (let redirects = 0; ; redirects++) {
    const { address, family } = await resolvePublicAddress(url, signal);

    let hop: HopResponse;
    try {
      hop = await withDeadline(transport({ url, address, family, headers: REQUEST_HEADERS, signal, maxBytes }), signal);
    } catch (err) {
      if (err instanceof SafeFetchError) throw err;
      if (signal.aborted) throw new SafeFetchError("timeout", "Timed out");
      throw new SafeFetchError("network", `Request failed (${(err as { code?: string })?.code ?? "network error"})`);
    }

    const location = hop.headers.location;
    if (REDIRECT_STATUSES.has(hop.status) && location) {
      if (redirects >= maxRedirects) throw new SafeFetchError("too_many_redirects", "Too many redirects");
      url = parseUrl(Array.isArray(location) ? location[0] : location, url);
      continue;
    }

    const contentType = hop.headers["content-type"];
    return {
      url: url.toString(),
      status: hop.status,
      contentType: (Array.isArray(contentType) ? contentType[0] : contentType) ?? null,
      body: hop.body ?? Buffer.alloc(0),
      truncated: hop.truncated ?? false,
    };
  }
}
