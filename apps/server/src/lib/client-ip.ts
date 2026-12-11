/**
 * The client IP that rate limiting and the bank's PSU headers use (BB-7). It comes from the TCP
 * peer, never from a header the client can choose: `X-Forwarded-For` is honoured only when the
 * peer is a trusted proxy (`TRUSTED_PROXIES`), and then only up to the first hop that isn't one.
 */
import { BlockList, isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { MiddlewareHandler } from "hono";

/**
 * Request header carrying the resolved client IP to better-auth (`ipAddressHeaders`) and the
 * routes. Set by {@link clientIpMiddleware} only; a client-sent one is always removed.
 */
export const CLIENT_IP_HEADER = "x-budget-budget-client-ip";

/** "::ffff:192.0.2.1" (an IPv4 peer on a dual-stack socket) → "192.0.2.1". */
function unmapped(address: string): string {
  const v4 = address.toLowerCase().startsWith("::ffff:") ? address.slice(7) : "";
  return isIP(v4) === 4 ? v4 : address;
}

/** Whether `entry` is an IP address or CIDR range that {@link trustedProxies} accepts. */
export function isProxyEntry(entry: string): boolean {
  const [address = "", prefix, ...rest] = entry.split("/");
  const family = isIP(unmapped(address));
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d+$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

export interface TrustedProxies {
  has(address: string): boolean;
}

/** Parses `TRUSTED_PROXIES` entries (validated by the config, see {@link isProxyEntry}). */
export function trustedProxies(entries: readonly string[]): TrustedProxies {
  const list = new BlockList();
  for (const entry of entries) {
    const [raw = "", prefix] = entry.split("/");
    const address = unmapped(raw);
    const type = isIP(address) === 4 ? "ipv4" : "ipv6";
    if (prefix === undefined) list.addAddress(address, type);
    else list.addSubnet(address, Number(prefix), type);
  }
  return {
    has(address) {
      const ip = unmapped(address);
      const family = isIP(ip);
      return family !== 0 && list.check(ip, family === 4 ? "ipv4" : "ipv6");
    },
  };
}

/**
 * The client IP of a request that arrived from `peer` (the socket address). Walks the chain
 * `X-Forwarded-For, peer` from the right while the current hop is a trusted proxy; the first
 * untrusted hop is the client. Entries left of it are whatever the client sent and are ignored.
 * A malformed entry ends the walk at the proxy that reported it.
 */
export function resolveClientIp(
  peer: string,
  forwardedFor: string | undefined,
  trusted: TrustedProxies,
): string {
  let client = unmapped(peer);
  const hops = (forwardedFor ?? "").split(",").map((hop) => hop.trim());
  while (trusted.has(client)) {
    const next = hops.pop();
    if (next === undefined || isIP(unmapped(next)) === 0) break;
    client = unmapped(next);
  }
  return client;
}

/** The socket address; `undefined` when the request didn't come through the Node server. */
function peerOf(c: Parameters<typeof getConnInfo>[0]): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    return undefined;
  }
}

/**
 * Replaces any incoming {@link CLIENT_IP_HEADER} with the resolved client IP. Without a socket
 * address the header stays absent: better-auth then treats the request as having no IP.
 */
export function clientIpMiddleware(trusted: TrustedProxies): MiddlewareHandler {
  return async (c, next) => {
    const headers = c.req.raw.headers;
    headers.delete(CLIENT_IP_HEADER);
    const peer = peerOf(c);
    if (peer)
      headers.set(
        CLIENT_IP_HEADER,
        resolveClientIp(peer, c.req.header("x-forwarded-for"), trusted),
      );
    await next();
  };
}
