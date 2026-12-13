import { describe, expect, it } from "vitest";
import { classifyUrl, findFirstUrl } from "./url";

describe("findFirstUrl", () => {
  it("returns null when there is no link", () => {
    expect(findFirstUrl("buy milk tomorrow")).toBeNull();
    expect(findFirstUrl("see example.com")).toBeNull(); // bare domains are not links
    expect(findFirstUrl("")).toBeNull();
  });

  it("takes the first URL and keeps the rest as the note", () => {
    expect(findFirstUrl("read this later https://example.com/a?b=1 for the exam")).toEqual({
      url: "https://example.com/a?b=1",
      note: "read this later for the exam",
    });
    expect(findFirstUrl("https://a.com/one and https://b.com/two")).toEqual({
      url: "https://a.com/one",
      note: "and https://b.com/two",
    });
  });

  it("handles a link on its own", () => {
    expect(findFirstUrl("  https://example.com/post  ")).toEqual({ url: "https://example.com/post", note: "" });
  });

  it("strips trailing punctuation and unbalanced brackets", () => {
    expect(findFirstUrl("look (https://example.com/x).")?.url).toBe("https://example.com/x");
    expect(findFirstUrl("wow https://example.com/y!")?.url).toBe("https://example.com/y");
    expect(findFirstUrl("https://en.wikipedia.org/wiki/Rust_(programming_language)")?.url).toBe(
      "https://en.wikipedia.org/wiki/Rust_(programming_language)",
    );
  });

  it("accepts www. links and upgrades them to https", () => {
    expect(findFirstUrl("www.example.com/page is good")).toEqual({
      url: "https://www.example.com/page",
      note: "is good",
    });
  });

  it("keeps multi-line notes tidy", () => {
    expect(findFirstUrl("Line one\nhttps://example.com\n\n\n\nLine two")?.note).toBe("Line one\n\nLine two");
  });
});

describe("classifyUrl", () => {
  const ID = "dQw4w9WgXcQ";
  const watch = `https://www.youtube.com/watch?v=${ID}`;

  it("recognises YouTube watch, youtu.be and shorts links and normalises them", () => {
    for (const url of [
      `https://www.youtube.com/watch?v=${ID}`,
      `https://youtube.com/watch?v=${ID}&t=42s`,
      `https://m.youtube.com/watch?feature=share&v=${ID}`,
      `https://youtu.be/${ID}`,
      `https://youtu.be/${ID}?si=abc`,
      `https://www.youtube.com/shorts/${ID}`,
      `https://youtube.com/shorts/${ID}?feature=share`,
    ]) {
      expect(classifyUrl(url), url).toEqual({ kind: "youtube", videoId: ID, watchUrl: watch });
    }
  });

  it("treats other YouTube pages and malformed ids as web", () => {
    expect(classifyUrl("https://www.youtube.com/@somechannel")).toEqual({ kind: "web" });
    expect(classifyUrl("https://www.youtube.com/watch")).toEqual({ kind: "web" });
    expect(classifyUrl("https://www.youtube.com/watch?v=short")).toEqual({ kind: "web" });
  });

  it("does not trust look-alike hosts", () => {
    expect(classifyUrl(`https://youtube.com.evil.example/watch?v=${ID}`)).toEqual({ kind: "web" });
    expect(classifyUrl(`https://notyoutube.com/watch?v=${ID}`)).toEqual({ kind: "web" });
    expect(classifyUrl("https://instagram.com.evil.example/p/abc")).toEqual({ kind: "web" });
    expect(classifyUrl("https://fakeinstagram.com/p/abc")).toEqual({ kind: "web" });
  });

  it("recognises Instagram", () => {
    for (const url of [
      "https://www.instagram.com/p/Cabc123/",
      "https://instagram.com/reel/Cxyz/?igsh=1",
      "https://m.instagram.com/someone",
      "https://instagr.am/p/abc",
    ]) {
      expect(classifyUrl(url), url).toEqual({ kind: "instagram" });
    }
  });

  it("treats everything else as web", () => {
    expect(classifyUrl("https://example.com/article")).toEqual({ kind: "web" });
    expect(classifyUrl("not a url")).toEqual({ kind: "web" });
  });
});
