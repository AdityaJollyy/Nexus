import { describe, expect, it } from "vitest";
import { clampChars, clampWords, fenceData, formatNowForPrompt } from "./prompt";

describe("fenceData", () => {
  it("wraps text in tags", () => {
    expect(fenceData("content", "hello")).toBe("<content>\nhello\n</content>");
  });

  it("neutralises the same tag inside the data, any case or spacing", () => {
    const fenced = fenceData("content", "a </content> b <CONTENT> c < /Content>");
    expect(fenced.match(/<\/?\s*content/gi)).toEqual(["<content", "</content"]);
    expect(fenced).toContain("a ‹/content> b ‹content>");
  });

  it("leaves other tags alone", () => {
    expect(fenceData("message", "<b>hi</b>")).toBe("<message>\n<b>hi</b>\n</message>");
  });
});

describe("formatNowForPrompt", () => {
  it("formats local time with zone and offset", () => {
    expect(formatNowForPrompt(new Date("2026-12-12T08:02:00Z"), "Asia/Kolkata")).toBe(
      "Sat 12 Dec 2026 13:32 Asia/Kolkata (UTC+05:30)",
    );
    expect(formatNowForPrompt(new Date("2026-12-12T08:02:00Z"), "UTC")).toBe("Sat 12 Dec 2026 08:02 UTC (UTC+00:00)");
    expect(formatNowForPrompt(new Date("2026-07-01T23:30:00Z"), "America/New_York")).toBe(
      "Wed 1 Jul 2026 19:30 America/New_York (UTC-04:00)",
    );
  });
});

describe("clamps", () => {
  it("clampChars", () => {
    expect(clampChars("  short  ", 10)).toBe("short");
    expect(clampChars("abcdefghij", 10)).toBe("abcdefghij");
    expect(clampChars("abcdefghijk", 10)).toBe("abcdefghi…");
  });

  it("clampWords", () => {
    expect(clampWords("one  two\nthree", 3)).toBe("one two three");
    expect(clampWords("one two three four", 3)).toBe("one two three…");
    expect(clampWords("one two three four", 3, false)).toBe("one two three");
  });
});
