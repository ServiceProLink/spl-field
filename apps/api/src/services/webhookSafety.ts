import { isIP } from "node:net";

/**
 * SSRF protection for outbound webhook target URLs (Dec 12, 2026).
 *
 * A contractor types the URL, so it must never reach our own network or a cloud metadata service. We require https,
 * refuse credentials in the URL, refuse internal-looking host names, refuse every private / loopback / link-local /
 * metadata / reserved IP (v4 and v6, including v4 hidden inside v6), and refuse any host name that RESOLVES to one.
 * The same checks run again at send time, and the real connection re-checks the address it is about to use.
 */

export type HostResolver = (hostname: string) => Promise<string[]>;

/** Reasons are short and safe to show to the contractor. */
export class WebhookUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookUrlError";
  }
}

function parseIPv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

/** Eight 16-bit groups, or null when the text is not a valid IPv6 address. */
export function parseIPv6(input: string): number[] | null {
  let text = input.trim().toLowerCase();
  if (text.startsWith("[") && text.endsWith("]")) text = text.slice(1, -1);
  if (!text || text.includes("%") || !text.includes(":")) return null;
  // Embedded IPv4 in the last 32 bits (::ffff:1.2.3.4).
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) return null;
    text = text.slice(0, lastColon + 1) + ((v4[0]! << 8) | v4[1]!).toString(16) + ":" + ((v4[2]! << 8) | v4[3]!).toString(16);
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      groups.push(parseInt(g, 16));
    }
    return groups;
  };
  const head = toGroups(halves[0]!);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = toGroups(halves[1]!);
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

/** Why an IPv4 address is not allowed, or null when it is a normal public address. */
export function blockedIPv4(parts: number[]): string | null {
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return "this-network address";
  if (a === 10) return "private network address";
  if (a === 100 && b >= 64 && b <= 127) return "shared (carrier-grade NAT) address";
  if (a === 127) return "loopback address";
  if (a === 169 && b === 254) return "link-local or cloud metadata address";
  if (a === 172 && b >= 16 && b <= 31) return "private network address";
  if (a === 192 && b === 0 && c === 0) return "reserved address";
  if (a === 192 && b === 0 && c === 2) return "documentation address";
  if (a === 192 && b === 168) return "private network address";
  if (a === 192 && b === 88 && c === 99) return "reserved address";
  if (a === 198 && (b === 18 || b === 19)) return "benchmark-test address";
  if (a === 198 && b === 51 && c === 100) return "documentation address";
  if (a === 203 && b === 0 && c === 113) return "documentation address";
  if (a >= 224) return "multicast or reserved address";
  return null;
}

export function blockedIPv6(groups: number[]): string | null {
  const g = groups as [number, number, number, number, number, number, number, number];
  const v4From = (hi: number, lo: number) => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  if (g.every((n) => n === 0)) return "unspecified address";
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return "loopback address";
  // IPv4-mapped (::ffff:a.b.c.d) and the old IPv4-compatible form (::a.b.c.d): judge the IPv4 inside.
  if (g.slice(0, 5).every((n) => n === 0) && (g[5] === 0xffff || g[5] === 0)) return blockedIPv4(v4From(g[6], g[7])) ?? (g[5] === 0 ? "reserved address" : null);
  // NAT64 64:ff9b::/96 and 6to4 2002::/16 carry an IPv4 address.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return blockedIPv4(v4From(g[6], g[7])) ?? "translation address";
  if (g[0] === 0x2002) return blockedIPv4(v4From(g[1], g[2])) ?? "6to4 address";
  if ((g[0] & 0xfe00) === 0xfc00) return "private (unique-local) address";
  if ((g[0] & 0xffc0) === 0xfe80) return "link-local address";
  if ((g[0] & 0xffc0) === 0xfec0) return "site-local address";
  if ((g[0] & 0xff00) === 0xff00) return "multicast address";
  if (g[0] === 0x2001 && g[1] === 0x0db8) return "documentation address";
  if (g[0] === 0x2001 && g[1] === 0) return "reserved (Teredo) address";
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return "discard-only address";
  return null;
}

/** Why an IP (v4 or v6, any notation) is not allowed, or null when it is public. Unparseable text is blocked. */
export function blockedIp(ip: string): string | null {
  const text = ip.trim().replace(/^\[|\]$/g, "");
  const kind = isIP(text);
  if (kind === 4) return blockedIPv4(parseIPv4(text) ?? [0, 0, 0, 0]);
  const groups = parseIPv6(text);
  if (groups) return blockedIPv6(groups);
  return "unreadable address";
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".localdomain", ".home.arpa", ".lan", ".intranet", ".corp", ".private", ".test", ".invalid", ".example"];

export type UrlRules = { allowHttp?: boolean };

/** Syntax and host-name checks only (no DNS). Returns the parsed URL or throws WebhookUrlError. */
export function checkWebhookUrlSyntax(raw: unknown, rules: UrlRules = {}): URL {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) throw new WebhookUrlError("Enter the web address (URL) that should receive the events.");
  if (text.length > 2000) throw new WebhookUrlError("That web address is too long.");
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new WebhookUrlError("That doesn't look like a web address. It should start with https://");
  }
  if (url.protocol !== "https:" && !(rules.allowHttp && url.protocol === "http:")) throw new WebhookUrlError("The address must start with https://");
  if (url.username || url.password) throw new WebhookUrlError("The address can't contain a username or password.");
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new WebhookUrlError("The address needs a host name.");
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIP(bare) || bare.includes(":")) {
    const reason = blockedIp(bare);
    if (reason) throw new WebhookUrlError("That address points at a " + reason + ", which isn't allowed.");
    return url;
  }
  if (host === "localhost" || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) throw new WebhookUrlError("Internal and local addresses aren't allowed.");
  if (!host.includes(".")) throw new WebhookUrlError("Use a full public host name, like hooks.zapier.com.");
  return url;
}

/**
 * Full check: syntax, then resolve the host name and refuse it if ANY answer is a private / reserved address.
 * Returns the parsed URL and the addresses it resolved to.
 */
export async function assertSafeWebhookTarget(raw: unknown, resolve: HostResolver, rules: UrlRules = {}): Promise<{ url: URL; addresses: string[] }> {
  const url = checkWebhookUrlSyntax(raw, rules);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) || host.includes(":")) return { url, addresses: [host] };
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new WebhookUrlError("We couldn't find that host name. Check the address for typos.");
  }
  if (!addresses.length) throw new WebhookUrlError("We couldn't find that host name. Check the address for typos.");
  for (const address of addresses) {
    const reason = blockedIp(address);
    if (reason) throw new WebhookUrlError("That host name points at a " + reason + ", which isn't allowed.");
  }
  return { url, addresses };
}
