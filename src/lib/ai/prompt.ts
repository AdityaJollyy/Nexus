/** Small pure helpers for building prompts. */

/**
 * Wraps untrusted text in <tag>…</tag>, neutralising any opening or closing
 * tag of the same name inside it so the data cannot break out of the fence.
 */
export function fenceData(tag: string, text: string): string {
  const pattern = new RegExp(`<(/?)\\s*${tag}\\b`, "gi");
  const safe = text.replace(pattern, (_m, slash: string) => `‹${slash}${tag}`);
  return `<${tag}>\n${safe}\n</${tag}>`;
}

/**
 * "Sat 12 Dec 2026 13:32 Asia/Kolkata (UTC+05:30)": the user's local time,
 * named zone and numeric offset, for date-resolution in prompts.
 */
export function formatNowForPrompt(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";

  // longOffset is "GMT+05:30", or plain "GMT" for UTC.
  const offset = get("timeZoneName").replace(/^GMT/, "") || "+00:00";
  return `${get("weekday")} ${get("day")} ${get("month")} ${get("year")} ${get("hour")}:${get("minute")} ${timeZone} (UTC${offset})`;
}

/** Truncates to at most `max` characters, ending with "…" when cut. */
export function clampChars(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max - 1).trimEnd()}…`;
}

/** Keeps at most `max` whitespace-separated words, ending with "…" when cut. */
export function clampWords(text: string, max: number, ellipsis = true): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(" ");
  return words.slice(0, max).join(" ") + (ellipsis ? "…" : "");
}
