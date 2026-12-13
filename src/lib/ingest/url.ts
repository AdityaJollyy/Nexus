/** Pure URL helpers: finding the first link in a message and classifying it. */

const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?'"*_~]+$/;

/** Strips trailing punctuation and unbalanced closing brackets ("(see https://x.com/a)."). */
function trimUrlCandidate(raw: string): string {
  let s = raw;
  for (;;) {
    const before = s;
    s = s.replace(TRAILING_PUNCTUATION, "");
    for (const [open, close] of [
      ["(", ")"],
      ["[", "]"],
      ["{", "}"],
    ] as const) {
      if (s.endsWith(close) && s.split(close).length > s.split(open).length) s = s.slice(0, -1);
    }
    if (s === before) return s;
  }
}

export type FoundUrl = {
  /** Absolute http(s) URL. */
  url: string;
  /** The message with that URL removed: the user's own note. */
  note: string;
};

/** First http(s) or www. link in `text`, plus the remaining text as the note. */
export function findFirstUrl(text: string): FoundUrl | null {
  for (const match of text.matchAll(URL_PATTERN)) {
    const candidate = trimUrlCandidate(match[0]);
    const absolute = /^www\./i.test(candidate) ? `https://${candidate}` : candidate;
    let parsed: URL;
    try {
      parsed = new URL(absolute);
    } catch {
      continue;
    }
    if (!parsed.hostname.includes(".") && !parsed.hostname.startsWith("[")) continue;

    const start = match.index;
    const rest = `${text.slice(0, start)} ${text.slice(start + candidate.length)}`;
    const note = rest
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    return { url: parsed.toString(), note };
  }
  return null;
}

export type LinkKind = { kind: "youtube"; videoId: string; watchUrl: string } | { kind: "instagram" } | { kind: "web" };

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com"]);
const INSTAGRAM_HOSTS = /^(?:[a-z0-9-]+\.)*instagram\.com$|^instagr\.am$/;

function youtubeId(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === "youtu.be") return url.pathname.split("/")[1] ?? null;
  if (!YOUTUBE_HOSTS.has(host)) return null;
  if (url.pathname === "/watch") return url.searchParams.get("v");
  const shorts = /^\/shorts\/([^/]+)/.exec(url.pathname);
  return shorts ? shorts[1] : null;
}

/** YouTube watch/shorts/youtu.be → youtube; any instagram.com host → instagram; else web. */
export function classifyUrl(input: string): LinkKind {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return { kind: "web" };
  }

  const id = youtubeId(url);
  if (id && YOUTUBE_ID.test(id)) {
    return { kind: "youtube", videoId: id, watchUrl: `https://www.youtube.com/watch?v=${id}` };
  }
  if (INSTAGRAM_HOSTS.test(url.hostname.toLowerCase())) return { kind: "instagram" };
  return { kind: "web" };
}
