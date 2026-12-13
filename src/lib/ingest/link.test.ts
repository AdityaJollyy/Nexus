import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { GEMINI_API_KEY: "k", MODEL_FAST: "fast" } }));
vi.mock("./ssrf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ssrf")>()),
  safeFetch: vi.fn(),
}));

import { extractArticle, extractLink, INSTAGRAM_NOTICE, INSTAGRAM_NOTICE_NO_NOTE, MAX_CONTENT_CHARS, normalizeText } from "./link";
import { safeFetch, SafeFetchError } from "./ssrf";

const mockSafeFetch = vi.mocked(safeFetch);

const paragraph = (n: number) =>
  `<p>Paragraph ${n}: Rust's ownership model guarantees memory safety without a garbage collector, using borrowing rules checked at compile time, which is why systems programmers like it.</p>`;

const ARTICLE_HTML = `<!doctype html><html><head>
<title>Ownership in Rust | Example Blog</title>
<meta property="og:description" content="A short guide to ownership.">
</head><body>
<nav><a href="/">Home</a> <a href="/about">About</a></nav>
<article>
  <h1>Ownership in Rust</h1>
  <p class="byline">By Jane Doe</p>
  ${[1, 2, 3, 4, 5, 6].map(paragraph).join("\n")}
</article>
<footer>© Example</footer>
<script>window.evil = true</script>
</body></html>`;

beforeEach(() => {
  mockSafeFetch.mockReset();
});

describe("extractArticle", () => {
  it("extracts the article with Readability", () => {
    const result = extractArticle(Buffer.from(ARTICLE_HTML), "https://blog.example/rust", "text/html; charset=utf-8");
    expect(result?.method).toBe("readability");
    expect(result?.title).toMatch(/Ownership in Rust/);
    expect(result?.text).toContain("Paragraph 1: Rust's ownership model");
    expect(result?.text).toContain("Paragraph 6");
    expect(result?.text).not.toContain("window.evil");
  });

  it("falls back to <title> and og:description when there is no article text", () => {
    const html = `<html><head><title>Tiny page</title><meta property="og:description" content="Just a teaser."></head><body><div id="app"></div></body></html>`;
    expect(extractArticle(html, "https://spa.example/", "text/html")).toEqual({
      method: "meta",
      title: "Tiny page",
      byline: null,
      text: "Just a teaser.",
    });
  });

  it("returns null when there is nothing at all", () => {
    expect(extractArticle("<html><body><div></div></body></html>", "https://x.example/", null)).toBeNull();
  });

  it("truncates very long text to 20,000 characters", () => {
    const long = `<html><head><title>Long</title></head><body><article>${Array.from({ length: 400 }, (_, i) => paragraph(i)).join("")}</article></body></html>`;
    const result = extractArticle(long, "https://x.example/", "text/html");
    expect(result!.text.length).toBeLessThanOrEqual(MAX_CONTENT_CHARS + 1);
    expect(result!.text.endsWith("…")).toBe(true);
  });

  it("decodes the charset from the Content-Type", () => {
    const latin1 = Buffer.from("<html><head><title>Caf\xe9</title></head><body></body></html>", "latin1");
    expect(extractArticle(latin1, "https://x.example/", "text/html; charset=ISO-8859-1")?.title).toBe("Café");
  });
});

describe("normalizeText", () => {
  it("collapses spaces and blank lines", () => {
    expect(normalizeText("  a   b \r\n\r\n\r\n\r\n c  d ")).toBe("a b\n\nc d");
  });
});

describe("extractLink", () => {
  it("never fetches Instagram and is honest about it", async () => {
    const withNote = await extractLink("https://www.instagram.com/reel/abc/", "pasta recipe");
    expect(withNote).toMatchObject({ sourceType: "instagram", content: "", notice: INSTAGRAM_NOTICE });
    const noNote = await extractLink("https://www.instagram.com/reel/abc/", "");
    expect(noNote.notice).toBe(INSTAGRAM_NOTICE_NO_NOTE);
    expect(mockSafeFetch).not.toHaveBeenCalled();
  });

  it("reads a web page via safeFetch", async () => {
    mockSafeFetch.mockResolvedValueOnce({
      url: "https://blog.example/rust",
      status: 200,
      contentType: "text/html; charset=utf-8",
      body: Buffer.from(ARTICLE_HTML),
      truncated: false,
    });
    const result = await extractLink("https://blog.example/rust", "");
    expect(result).toMatchObject({ sourceType: "link", sourceUrl: "https://blog.example/rust", notice: null });
    expect(result.content).toMatch(/^Title: .*Ownership in Rust/);
    expect(result.content).toContain("Paragraph 3");
  });

  it("degrades to link + note when the fetch is blocked", async () => {
    mockSafeFetch.mockRejectedValueOnce(new SafeFetchError("blocked", "Address is not public"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await extractLink("http://intranet.example/", "team wiki");
    expect(result).toMatchObject({ sourceType: "link", content: "" });
    expect(result.notice).toMatch(/private or non-web address/);
  });

  it("degrades on HTTP errors and non-HTML content", async () => {
    mockSafeFetch.mockResolvedValueOnce({ url: "u", status: 404, contentType: "text/html", body: Buffer.alloc(0), truncated: false });
    expect((await extractLink("https://x.example/missing", "")).notice).toMatch(/HTTP 404/);

    mockSafeFetch.mockResolvedValueOnce({ url: "u", status: 200, contentType: "application/pdf", body: Buffer.from("%PDF"), truncated: false });
    expect((await extractLink("https://x.example/a.pdf", "")).notice).toMatch(/isn't a web page \(application\/pdf\)/);
  });
});
