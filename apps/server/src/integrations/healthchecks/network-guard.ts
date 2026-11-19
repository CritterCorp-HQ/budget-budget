/**
 * Decides which addresses the Healthchecks pinger may talk to (SSRF protection, issue #67,
 * docs/integrations/healthchecks.md#ssrf-protection).
 *
 * Pure functions, no I/O: addresses are classified, allowlist entries are parsed and matched,
 * ping URLs are inspected. The DNS side (resolving, checking *every* resolved address at connect
 * time) lives in `transport.ts`.
 *
 * Every address falls into one of three classes:
 * - `public`: reachable by anybody on the internet; always allowed.
 * - `private`: loopback, RFC 1918, CGNAT, unique-local and other special-purpose ranges; allowed
 *   only through an allowlist entry.
 * - `blocked`: unspecified, link-local (incl. cloud metadata services), multicast, broadcast and
 *   reserved ranges; never allowed, not even by the allowlist.
 *
 * IPv6 forms that embed an IPv4 address (IPv4-mapped `::ffff:a.b.c.d`, IPv4-compatible `::a.b.c.d`,
 * IPv4-translated, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`) are judged by the embedded IPv4 address.
 */
import { isIP } from "node:net";

export type AddressClass = "public" | "private" | "blocked";

/** Allowlist entry as stored: a hostname, or an IP address / CIDR range. */
export type AllowlistKind = "host" | "network";

export interface Network {
  family: 4 | 6;
  /** The address bits, host bits zeroed. 4 or 16 bytes. */
  bytes: readonly number[];
  prefix: number;
}

/** What the instance owner allows on top of public addresses. */
export interface PingPolicy {
  /** Lowercase hostnames without trailing dot; matched exactly (no wildcards). */
  hosts: ReadonlySet<string>;
  networks: readonly Network[];
}

export const NO_ALLOWLIST: PingPolicy = { hosts: new Set(), networks: [] };

// --- Addresses ---------------------------------------------------------------

/** An address as bytes; IPv6 forms that embed an IPv4 address are reduced to that IPv4 address. */
export interface NormalizedAddress {
  family: 4 | 6;
  bytes: readonly number[];
}

/** Strict dotted quad: four decimal numbers 0-255, no leading zeros (those mean octal to some). */
export function parseIPv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    bytes.push(value);
  }
  return bytes;
}

export function parseIPv6(input: string): number[] | null {
  const text = input.split("%")[0] ?? "";
  if (!text.includes(":")) return null;
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string): number[] | null => {
    if (part === "") return [];
    const items = part.split(":");
    const out: number[] = [];
    for (const [index, item] of items.entries()) {
      if (index === items.length - 1 && item.includes(".")) {
        const v4 = parseIPv4(item);
        if (!v4) return null;
        out.push((v4[0] ?? 0) * 256 + (v4[1] ?? 0), (v4[2] ?? 0) * 256 + (v4[3] ?? 0));
      } else if (/^[0-9a-f]{1,4}$/i.test(item)) {
        out.push(Number.parseInt(item, 16));
      } else {
        return null;
      }
    }
    return out;
  };
  const head = groups(halves[0] ?? "");
  const tail = halves.length === 2 ? groups(halves[1] ?? "") : [];
  if (!head || !tail) return null;
  let all: number[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    all = [...head, ...new Array<number>(missing).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    all = head;
  }
  return all.flatMap((group) => [group >> 8, group & 0xff]);
}

const zeros = (bytes: readonly number[], from: number, to: number) =>
  bytes.slice(from, to).every((b) => b === 0);

/** The IPv4 address an IPv6 address embeds, or null for a genuine IPv6 address. */
function embeddedIPv4(b: readonly number[]): number[] | null {
  const tail = b.slice(12, 16);
  // ::ffff:a.b.c.d (mapped)
  if (zeros(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return tail;
  // ::ffff:0:a.b.c.d (translated)
  if (zeros(b, 0, 8) && b[8] === 0xff && b[9] === 0xff && b[10] === 0 && b[11] === 0) return tail;
  // ::a.b.c.d (compatible); `::` and `::1` are not addresses of that kind
  if (zeros(b, 0, 12)) {
    const isUnspecifiedOrLoopback = zeros(tail, 0, 3) && (tail[3] ?? 0) <= 1;
    return isUnspecifiedOrLoopback ? null : tail;
  }
  // 64:ff9b::a.b.c.d (NAT64)
  if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zeros(b, 4, 12)) return tail;
  // 2002:aabb:ccdd::/48 (6to4)
  if (b[0] === 0x20 && b[1] === 0x02) return b.slice(2, 6);
  return null;
}

/** Parses an IP address in any textual form `node:net` accepts; null when it is none. */
export function normalizeAddress(text: string): NormalizedAddress | null {
  const family = isIP(text.split("%")[0] ?? "");
  if (family === 4) {
    const bytes = parseIPv4(text);
    return bytes ? { family: 4, bytes } : null;
  }
  if (family === 6) {
    const bytes = parseIPv6(text);
    if (!bytes) return null;
    const embedded = embeddedIPv4(bytes);
    return embedded ? { family: 4, bytes: embedded } : { family: 6, bytes };
  }
  return null;
}

function classifyIPv4(b: readonly number[]): AddressClass {
  const [a = 0, second = 0, third = 0] = b;
  if (a === 0) return "blocked"; // 0.0.0.0/8: unspecified, "this network"
  if (a >= 224) return "blocked"; // multicast, reserved, broadcast
  if (a === 169 && second === 254) return "blocked"; // link-local, cloud metadata
  if (a === 10) return "private";
  if (a === 100 && (second & 0xc0) === 64) return "private"; // CGNAT 100.64.0.0/10
  if (a === 127) return "private"; // loopback
  if (a === 172 && (second & 0xf0) === 16) return "private";
  if (a === 192 && second === 168) return "private";
  if (a === 192 && second === 0 && (third === 0 || third === 2)) return "private";
  if (a === 192 && second === 88 && third === 99) return "private"; // 6to4 relay anycast
  if (a === 198 && (second & 0xfe) === 18) return "private"; // benchmarking
  if (a === 198 && second === 51 && third === 100) return "private"; // documentation
  if (a === 203 && second === 0 && third === 113) return "private"; // documentation
  return "public";
}

function classifyIPv6(b: readonly number[]): AddressClass {
  if (zeros(b, 0, 16)) return "blocked"; // ::
  if (zeros(b, 0, 15) && b[15] === 1) return "private"; // ::1
  if (b[0] === 0xff) return "blocked"; // multicast
  if (b[0] === 0xfe && ((b[1] ?? 0) & 0xc0) === 0x80) return "blocked"; // fe80::/10 link-local
  if (((b[0] ?? 0) & 0xfe) === 0xfc) return "private"; // fc00::/7 unique local
  if (((b[0] ?? 0) & 0xe0) !== 0x20) return "private"; // outside 2000::/3: not global unicast
  if (b[0] === 0x20 && b[1] === 0x01) {
    if (((b[2] ?? 0) & 0xfe) === 0) return "private"; // 2001::/23 protocol assignments, Teredo
    if (b[2] === 0x0d && b[3] === 0xb8) return "private"; // 2001:db8::/32 documentation
  }
  if (b[0] === 0x3f && b[1] === 0xff && ((b[2] ?? 0) & 0xf0) === 0) return "private"; // 3fff::/20
  return "public";
}

export function classifyNormalized({ family, bytes }: NormalizedAddress): AddressClass {
  return family === 4 ? classifyIPv4(bytes) : classifyIPv6(bytes);
}

/** Class of an IP address given as text; anything that isn't an IP address counts as blocked. */
export function classifyAddress(text: string): AddressClass {
  const address = normalizeAddress(text);
  return address ? classifyNormalized(address) : "blocked";
}

// --- Allowlist -----------------------------------------------------------------

function mask(bytes: readonly number[], prefix: number): number[] {
  return bytes.map((byte, index) => {
    const bits = Math.max(0, Math.min(8, prefix - index * 8));
    return byte & (0xff << (8 - bits)) & 0xff;
  });
}

function lastAddress(network: Network): number[] {
  return network.bytes.map((byte, index) => {
    const bits = Math.max(0, Math.min(8, network.prefix - index * 8));
    return byte | (0xff >> bits);
  });
}

function networkContains(network: Network, address: NormalizedAddress): boolean {
  if (network.family !== address.family) return false;
  const masked = mask(address.bytes, network.prefix);
  return masked.every((byte, index) => byte === network.bytes[index]);
}

export function formatAddress({ family, bytes }: NormalizedAddress): string {
  if (family === 4) return bytes.join(".");
  const groups: number[] = [];
  for (let i = 0; i < 16; i += 2) groups.push((bytes[i] ?? 0) * 256 + (bytes[i + 1] ?? 0));
  // Compress the longest run of zero groups (at least two) like RFC 5952.
  let bestStart = -1;
  let bestLength = 0;
  for (let i = 0; i < 8; ) {
    if (groups[i] !== 0) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < 8 && groups[j] === 0) j += 1;
    if (j - i > bestLength) {
      bestStart = i;
      bestLength = j - i;
    }
    i = j;
  }
  const hex = (g: number) => g.toString(16);
  if (bestLength < 2) return groups.map(hex).join(":");
  const left = groups.slice(0, bestStart).map(hex).join(":");
  const right = groups
    .slice(bestStart + bestLength)
    .map(hex)
    .join(":");
  return `${left}::${right}`;
}

export const MAX_ENTRY_LENGTH = 255;

export type EntryError =
  | "empty"
  | "invalid"
  /** A range that contains public addresses (nothing to allow there) or never-allowed ones. */
  | "too_broad"
  /** IPv6 notation for an IPv4 address: enter the IPv4 form instead. */
  | "use_ipv4_form";

export type ParsedEntry =
  | { ok: true; kind: "host"; value: string }
  | { ok: true; kind: "network"; value: string; network: Network }
  | { ok: false; error: EntryError };

/**
 * Parses what the instance owner typed into the allowlist.
 *
 * - **Hostname** (`healthchecks.lan`, `hc`): matches the host of a ping URL exactly,
 *   case-insensitively, trailing dot ignored. No wildcards, no ports, no paths. The host may
 *   then resolve to any `private` address (but never a `blocked` one).
 * - **IP address or CIDR range** (`192.168.1.20`, `192.168.1.0/24`, `fd00::/8`): every address
 *   the URL's host is or resolves to must be public or inside an entry. The range itself must be
 *   `private` from its first to its last address.
 */
export function parseAllowlistEntry(raw: string): ParsedEntry {
  const text = raw.trim().toLowerCase();
  if (text === "") return { ok: false, error: "empty" };
  if (text.length > MAX_ENTRY_LENGTH || /[\s\\?#@*[\]]/.test(text)) {
    return { ok: false, error: "invalid" };
  }

  const [addressText = "", prefixText, ...rest] = text.split("/");
  if (rest.length > 0) return { ok: false, error: "invalid" };

  if (isIP(addressText) !== 0 || /^[\d.]+$/.test(addressText)) {
    const address = isIP(addressText) === 4 ? parseIPv4(addressText) : parseIPv6(addressText);
    if (!address || isIP(addressText) === 0) return { ok: false, error: "invalid" };
    const family = address.length === 4 ? 4 : 6;
    if (family === 6 && (embeddedIPv4(address) || zeros(address, 0, 16))) {
      return { ok: false, error: "use_ipv4_form" };
    }
    const maxPrefix = family === 4 ? 32 : 128;
    let prefix = maxPrefix;
    if (prefixText !== undefined) {
      if (!/^\d{1,3}$/.test(prefixText)) return { ok: false, error: "invalid" };
      prefix = Number(prefixText);
      if (prefix > maxPrefix) return { ok: false, error: "invalid" };
    }
    const network: Network = { family, bytes: mask(address, prefix), prefix };
    const first = classifyNormalized({ family, bytes: network.bytes });
    const last = classifyNormalized({ family, bytes: lastAddress(network) });
    if (first !== "private" || last !== "private") return { ok: false, error: "too_broad" };
    return {
      ok: true,
      kind: "network",
      network,
      value: `${formatAddress({ family, bytes: network.bytes })}/${prefix}`,
    };
  }

  if (prefixText !== undefined || text.includes(":")) return { ok: false, error: "invalid" };
  const host = normalizeHostname(addressText);
  if (!host) return { ok: false, error: "invalid" };
  return { ok: true, kind: "host", value: host };
}

/** Lowercase ASCII (punycode) hostname without trailing dot, or null if it isn't one. */
export function normalizeHostname(text: string): string | null {
  const stripped = text.replace(/\.$/, "");
  if (stripped === "" || /[/?#@\s:[\]]/.test(stripped)) return null;
  let host: string;
  try {
    host = new URL(`http://${stripped}/`).hostname;
  } catch {
    return null;
  }
  // `0x7f.1` and `2130706433` come out of the URL parser as IP addresses: not host names.
  if (host === "" || host.length > 253 || isIP(host) !== 0) return null;
  if (!/^[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)*$/.test(host)) {
    return null;
  }
  return host;
}

export function buildPolicy(
  entries: readonly { kind: AllowlistKind; value: string }[],
): PingPolicy {
  const hosts = new Set<string>();
  const networks: Network[] = [];
  for (const entry of entries) {
    const parsed = parseAllowlistEntry(entry.value);
    if (!parsed.ok) continue; // never widen the policy because of a row we cannot read
    if (parsed.kind === "host") hosts.add(parsed.value);
    else networks.push(parsed.network);
  }
  return { hosts, networks };
}

/**
 * Whether the policy allows a connection to the address. `hostAllowed`: the name the address came
 * from is on the allowlist, which lifts `private` addresses but never `blocked` ones.
 */
export function isAddressAllowed(text: string, policy: PingPolicy, hostAllowed: boolean): boolean {
  const address = normalizeAddress(text);
  if (!address) return false;
  const kind = classifyNormalized(address);
  if (kind === "public") return true;
  if (kind === "blocked") return false;
  return hostAllowed || policy.networks.some((network) => networkContains(network, address));
}

// --- Hostnames and URLs ----------------------------------------------------------

/** Top-level names that never resolve on the public internet (RFC 6761/6762/8375, ICANN). */
const NON_PUBLIC_SUFFIXES = new Set([
  "localhost",
  "local",
  "localdomain",
  "internal",
  "home.arpa",
  "arpa",
  "lan",
  "intranet",
  "corp",
  "home",
  "test",
  "example",
  "invalid",
  "onion",
]);

/**
 * Whether a hostname can be a public DNS name: at least two labels (a single label is a Compose
 * service or LAN host name), no reserved non-public suffix, and a last label that is not
 * number-like (`127.1`, `0x7f.1` and friends are IPv4 shorthand, not names).
 */
export function isPublicLookingHostname(host: string): boolean {
  const labels = host.split(".");
  if (labels.length < 2) return false;
  const last = labels[labels.length - 1] ?? "";
  if (/^(0x[0-9a-f]*|\d+)$/i.test(last)) return false;
  for (let i = 1; i <= Math.min(2, labels.length); i += 1) {
    if (NON_PUBLIC_SUFFIXES.has(labels.slice(-i).join("."))) return false;
  }
  return true;
}

export type UrlInspection =
  /** Not an http(s) URL, or it carries credentials. */
  | { kind: "invalid" }
  /** The host or address is not allowed. */
  | { kind: "rejected" }
  | {
      kind: "ok";
      url: URL;
      /** The host name (not an address) is on the allowlist. */
      hostAllowed: boolean;
      /** Set when the URL names an IP address directly; no DNS involved. */
      literal: string | null;
    };

/**
 * Everything that can be decided without DNS: scheme, credentials, host shape, and the address
 * itself if the URL contains one. Must be passed again before each request: the policy may change.
 * Numeric, octal and hex IPv4 shorthand (`http://2130706433/`, `http://0x7f.1/`) is normalized by
 * the WHATWG URL parser to a dotted quad, which is then classified like any other literal.
 */
export function inspectPingUrl(raw: string, policy: PingPolicy): UrlInspection {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { kind: "invalid" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { kind: "invalid" };
  if (url.username !== "" || url.password !== "") return { kind: "invalid" };

  const bare = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0) {
    if (!isAddressAllowed(bare, policy, false)) return { kind: "rejected" };
    return { kind: "ok", url, hostAllowed: false, literal: bare };
  }
  const host = normalizeHostname(url.hostname);
  if (!host) return { kind: "rejected" };
  const hostAllowed = policy.hosts.has(host);
  if (!hostAllowed && !isPublicLookingHostname(host)) return { kind: "rejected" };
  return { kind: "ok", url, hostAllowed, literal: null };
}
