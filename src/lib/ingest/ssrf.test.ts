import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));

import { lookup } from "node:dns/promises";
import { embeddedIPv4, isBlockedAddress, parseIPv6 } from "./ip";
import { type HopResponse, nodeTransport, readLimited, safeFetch, SafeFetchError, type Transport } from "./ssrf";

const mockLookup = vi.mocked(lookup) as unknown as ReturnType<typeof vi.fn>;

/** DNS answers by hostname; unknown names fail like ENOTFOUND. */
function dnsAnswers(table: Record<string, string[]>) {
  mockLookup.mockImplementation(async (host: string) => {
    const addrs = table[host];
    if (!addrs) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
    return addrs.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  });
}

function okTransport(body = "<html><title>ok</title></html>"): ReturnType<typeof vi.fn<Transport>> {
  return vi.fn<Transport>(async () => ({
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: Buffer.from(body),
    truncated: false,
  }));
}

async function expectBlocked(promise: Promise<unknown>, code = "blocked") {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(SafeFetchError);
  expect((err as SafeFetchError).code).toBe(code);
}

beforeEach(() => {
  mockLookup.mockReset();
});

describe("isBlockedAddress", () => {
  it.each([
    ["127.0.0.1", "loopback"],
    ["127.255.255.254", "loopback"],
    ["10.0.0.1", "private 10/8"],
    ["172.16.0.1", "private 172.16/12"],
    ["172.31.255.255", "private 172.16/12"],
    ["192.168.1.1", "private 192.168/16"],
    ["169.254.169.254", "link-local / cloud metadata"],
    ["100.64.0.1", "CGNAT"],
    ["100.127.255.254", "CGNAT"],
    ["0.0.0.0", "0/8"],
    ["0.1.2.3", "0/8"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.250", "multicast"],
    ["255.255.255.255", "broadcast"],
    ["::1", "IPv6 loopback"],
    ["::", "IPv6 unspecified"],
    ["fc00::1", "unique local fc00::/7"],
    ["fd12:3456:789a::1", "unique local fc00::/7"],
    ["fe80::1", "IPv6 link-local"],
    ["fe80::1%eth0", "IPv6 link-local with zone"],
    ["ff02::1", "IPv6 multicast"],
    ["::ffff:127.0.0.1", "IPv4-mapped loopback"],
    ["::ffff:7f00:1", "IPv4-mapped loopback (hex)"],
    ["::ffff:10.0.0.1", "IPv4-mapped private"],
    ["::ffff:169.254.169.254", "IPv4-mapped link-local"],
    ["::ffff:100.64.0.1", "IPv4-mapped CGNAT"],
    ["0:0:0:0:0:ffff:c0a8:101", "IPv4-mapped 192.168.1.1, uncompressed"],
    ["64:ff9b::10.0.0.1", "NAT64 of private"],
    ["2002:7f00:1::", "6to4 of loopback"],
  ])("blocks %s (%s)", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });

  it.each(["93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "100.128.0.1"])(
    "allows public %s",
    (ip) => {
      expect(isBlockedAddress(ip)).toBe(false);
    },
  );

  it("fails closed on things that are not IPs", () => {
    expect(isBlockedAddress("example.com")).toBe(true);
    expect(isBlockedAddress("")).toBe(true);
    expect(isBlockedAddress("999.1.1.1")).toBe(true);
  });

  it("parses IPv6 and finds embedded IPv4", () => {
    expect(parseIPv6("::1")).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("[2001:db8::1]")).toEqual([0x2001, 0xdb8, 0, 0, 0, 0, 0, 1]);
    expect(parseIPv6("1.2.3.4")).toBeNull();
    expect(embeddedIPv4(parseIPv6("::ffff:1.2.3.4")!)).toBe("1.2.3.4");
    expect(embeddedIPv4(parseIPv6("2606:4700::1")!)).toBeNull();
  });
});

describe("safeFetch", () => {
  it.each([
    ["127.0.0.1"],
    ["10.1.2.3"],
    ["172.20.0.5"],
    ["192.168.0.10"],
    ["169.254.169.254"],
    ["100.64.12.34"],
    ["0.0.0.0"],
    ["224.0.0.251"],
    ["::1"],
    ["fc00::5"],
    ["fe80::abcd"],
    ["::ffff:127.0.0.1"],
    ["::ffff:192.168.1.1"],
  ])("refuses a host that resolves to %s, without connecting", async (address) => {
    dnsAnswers({ "evil.example": [address] });
    const transport = okTransport();
    await expectBlocked(safeFetch("https://evil.example/", { transport }));
    expect(transport).not.toHaveBeenCalled();
  });

  it("refuses when ANY resolved address is private (mixed DNS answer)", async () => {
    dnsAnswers({ "mixed.example": ["93.184.216.34", "10.0.0.7"] });
    const transport = okTransport();
    await expectBlocked(safeFetch("https://mixed.example/", { transport }));
    expect(transport).not.toHaveBeenCalled();
  });

  it("refuses IP-literal URLs to blocked ranges without a DNS lookup", async () => {
    const transport = okTransport();
    for (const url of [
      "http://127.0.0.1/",
      "http://2130706433/", // decimal 127.0.0.1
      "http://0x7f.1/",
      "http://[::1]/",
      "http://[::ffff:169.254.169.254]/latest/meta-data/",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      await expectBlocked(safeFetch(url, { transport }));
    }
    expect(mockLookup).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it("refuses localhost names, other schemes, other ports and credentials", async () => {
    const transport = okTransport();
    await expectBlocked(safeFetch("http://localhost/", { transport }));
    await expectBlocked(safeFetch("http://api.localhost/", { transport }));
    await expectBlocked(safeFetch("ftp://example.com/file", { transport }));
    await expectBlocked(safeFetch("file:///etc/passwd", { transport }));
    await expectBlocked(safeFetch("http://example.com:8080/", { transport }));
    await expectBlocked(safeFetch("https://example.com:22/", { transport }));
    await expectBlocked(safeFetch("https://user:pass@example.com/", { transport }));
    await expectBlocked(safeFetch("not a url", { transport }), "invalid_url");
    expect(transport).not.toHaveBeenCalled();
  });

  it("fetches a public host, pinned to the checked address, with a browser-like User-Agent", async () => {
    dnsAnswers({ "example.com": ["93.184.216.34"] });
    const transport = okTransport();
    const res = await safeFetch("https://example.com:443/page", { transport });

    expect(res).toMatchObject({ status: 200, url: "https://example.com/page", contentType: "text/html; charset=utf-8" });
    expect(res.body.toString()).toContain("<title>ok</title>");
    const req = transport.mock.calls[0][0];
    expect(req.address).toBe("93.184.216.34");
    expect(req.family).toBe(4);
    expect(req.headers["User-Agent"]).toMatch(/^Mozilla\/5\.0 .*Chrome\/\d+/);
  });

  it("blocks a redirect to 127.0.0.1 and never requests it", async () => {
    dnsAnswers({ "public.example": ["93.184.216.34"] });
    const transport = vi.fn<Transport>(async () => ({ status: 302, headers: { location: "http://127.0.0.1/admin" } }));

    await expectBlocked(safeFetch("https://public.example/start", { transport }));
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][0].url.hostname).toBe("public.example");
  });

  it("re-checks DNS on every hop (redirect to a name that resolves privately)", async () => {
    dnsAnswers({ "public.example": ["93.184.216.34"], "internal.example": ["192.168.0.5"] });
    const transport = vi.fn<Transport>(async () => ({ status: 301, headers: { location: "https://internal.example/" } }));

    await expectBlocked(safeFetch("https://public.example/", { transport }));
    expect(transport).toHaveBeenCalledTimes(1);
    expect(mockLookup).toHaveBeenCalledTimes(2);
  });

  it("follows up to 3 redirects (relative and absolute) and reports the final URL", async () => {
    dnsAnswers({ "a.example": ["93.184.216.34"], "b.example": ["93.184.216.35"] });
    const hops: HopResponse[] = [
      { status: 301, headers: { location: "/step2" } },
      { status: 302, headers: { location: "https://b.example/step3" } },
      { status: 307, headers: { location: "step4" } },
      { status: 200, headers: { "content-type": "text/plain" }, body: Buffer.from("done") },
    ];
    const transport = vi.fn<Transport>(async () => hops.shift()!);

    const res = await safeFetch("https://a.example/start", { transport });
    expect(res.url).toBe("https://b.example/step4");
    expect(res.body.toString()).toBe("done");
    expect(transport).toHaveBeenCalledTimes(4);
  });

  it("gives up after the 3rd redirect", async () => {
    dnsAnswers({ "loop.example": ["93.184.216.34"] });
    const transport = vi.fn<Transport>(async () => ({ status: 302, headers: { location: "/again" } }));
    await expectBlocked(safeFetch("https://loop.example/", { transport }), "too_many_redirects");
    expect(transport).toHaveBeenCalledTimes(4); // original + 3 redirects
  });

  it("times out a slow server", async () => {
    dnsAnswers({ "slow.example": ["93.184.216.34"] });
    const transport = vi.fn<Transport>(() => new Promise<HopResponse>(() => {}));
    await expectBlocked(safeFetch("https://slow.example/", { transport, timeoutMs: 50 }), "timeout");
  });

  it("reports DNS failures", async () => {
    dnsAnswers({});
    await expectBlocked(safeFetch("https://nope.example/", { transport: okTransport() }), "dns");
  });
});

describe("nodeTransport", () => {
  it("connects to the pinned address (not DNS), decompresses, and does not read redirect bodies", async () => {
    const server = createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "/elsewhere" });
        res.end("redirect body");
        return;
      }
      res.writeHead(200, { "content-type": "text/html", "content-encoding": "gzip", "x-host": req.headers.host ?? "" });
      res.end(gzipSync(Buffer.from(`<title>pinned</title> ua=${req.headers["user-agent"]}`)));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    try {
      const base = {
        address: "127.0.0.1",
        family: 4 as const,
        headers: { "User-Agent": "test-agent" },
        signal: AbortSignal.timeout(5000),
        maxBytes: 1024,
      };
      // "pinned.invalid" cannot resolve: reaching the server proves the pinned lookup was used.
      const ok = await nodeTransport({ ...base, url: new URL(`http://pinned.invalid:${port}/page`) });
      expect(ok.status).toBe(200);
      expect(ok.headers["x-host"]).toBe(`pinned.invalid:${port}`);
      expect(ok.body?.toString()).toBe("<title>pinned</title> ua=test-agent");

      const redirect = await nodeTransport({ ...base, url: new URL(`http://pinned.invalid:${port}/redirect`) });
      expect(redirect.status).toBe(302);
      expect(redirect.body).toBeUndefined();
      expect(redirect.headers.location).toBe("/elsewhere");
    } finally {
      server.close();
    }
  });
});

describe("readLimited", () => {
  it("reads a small body whole", async () => {
    const res = await readLimited(Readable.from([Buffer.from("hello "), Buffer.from("world")]), undefined, 1024);
    expect(res).toEqual({ body: Buffer.from("hello world"), truncated: false });
  });

  it("stops at the byte limit", async () => {
    const res = await readLimited(Readable.from([Buffer.alloc(600, 97), Buffer.alloc(600, 98)]), undefined, 1000);
    expect(res.body.length).toBe(1000);
    expect(res.truncated).toBe(true);
  });

  it("decompresses gzip and applies the limit to decompressed bytes", async () => {
    const bomb = gzipSync(Buffer.alloc(5 * 1024 * 1024, 120)); // 5 MB of "x", tiny compressed
    const res = await readLimited(Readable.from([bomb]), "gzip", 3 * 1024 * 1024);
    expect(res.body.length).toBe(3 * 1024 * 1024);
    expect(res.truncated).toBe(true);

    const small = await readLimited(Readable.from([gzipSync(Buffer.from("<p>hi</p>"))]), "gzip", 1024);
    expect(small.body.toString()).toBe("<p>hi</p>");
  });
});
