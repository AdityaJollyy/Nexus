import { BlockList, isIP } from "node:net";

/**
 * Is this IP address somewhere a server-side fetch must never go?
 * Pure; fails closed on anything it cannot parse.
 */

const BLOCKED_V4: readonly [string, number][] = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local (incl. cloud metadata 169.254.169.254)
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

const BLOCKED_V6: readonly [string, number][] = [
  ["::", 96], // unspecified (::), loopback (::1), deprecated IPv4-compatible
  ["64:ff9b:1::", 48], // local-use NAT64
  ["100::", 64], // discard
  ["2001::", 32], // Teredo
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
];

const v4List = new BlockList();
for (const [net, prefix] of BLOCKED_V4) v4List.addSubnet(net, prefix, "ipv4");
const v6List = new BlockList();
for (const [net, prefix] of BLOCKED_V6) v6List.addSubnet(net, prefix, "ipv6");

function isBlockedIPv4(ip: string): boolean {
  return v4List.check(ip, "ipv4");
}

/** Eight 16-bit groups, or null if not an IPv6 address. Accepts a dotted IPv4 tail. */
export function parseIPv6(ip: string): number[] | null {
  const addr = ip.replace(/^\[|\]$/g, "").replace(/%.*$/, ""); // brackets, zone id
  if (isIP(addr) !== 6) return null;

  let text = addr;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    text = `${text.slice(0, dotted.index)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }

  const [head, tail] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = tail === undefined ? 0 : 8 - left.length - right.length;
  const groups = [...left, ...Array<string>(fill).fill("0"), ...right].map((g) => Number.parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

function v4FromGroups(hi: number, lo: number): string {
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
}

/** The IPv4 address embedded in an IPv4-mapped, NAT64 or 6to4 IPv6 address. */
export function embeddedIPv4(groups: number[]): string | null {
  const zeros = (from: number, to: number) => groups.slice(from, to).every((g) => g === 0);
  if (zeros(0, 5) && groups[5] === 0xffff) return v4FromGroups(groups[6], groups[7]); // ::ffff:a.b.c.d
  if (groups[0] === 0x64 && groups[1] === 0xff9b && zeros(2, 6)) return v4FromGroups(groups[6], groups[7]); // 64:ff9b::/96
  if (groups[0] === 0x2002) return v4FromGroups(groups[1], groups[2]); // 6to4
  return null;
}

export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isBlockedIPv4(ip);

  const groups = parseIPv6(ip);
  if (!groups) return true;
  const v4 = embeddedIPv4(groups);
  if (v4 && isBlockedIPv4(v4)) return true;
  const canonical = groups.map((g) => g.toString(16)).join(":");
  return v6List.check(canonical, "ipv6");
}
