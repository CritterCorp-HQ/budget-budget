import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import {
  CLIENT_IP_HEADER,
  clientIpMiddleware,
  isProxyEntry,
  resolveClientIp,
  trustedProxies,
} from "./client-ip.ts";

describe("resolveClientIp", () => {
  const none = trustedProxies([]);
  const proxy = trustedProxies(["10.0.0.1", "172.16.0.0/12", "fd00::/8"]);

  it("is the socket address without trusted proxies, whatever the client forwards", () => {
    expect(resolveClientIp("203.0.113.5", undefined, none)).toBe("203.0.113.5");
    expect(resolveClientIp("203.0.113.5", "198.51.100.1", none)).toBe("203.0.113.5");
    expect(resolveClientIp("::ffff:203.0.113.5", undefined, none)).toBe("203.0.113.5");
  });

  it("takes the first untrusted hop from the right behind a trusted proxy", () => {
    expect(resolveClientIp("10.0.0.1", "203.0.113.5", proxy)).toBe("203.0.113.5");
    // The leftmost entries are whatever the client sent.
    expect(resolveClientIp("10.0.0.1", "1.1.1.1, 203.0.113.5", proxy)).toBe("203.0.113.5");
    // Chained proxies are skipped.
    expect(resolveClientIp("::ffff:172.18.0.3", "1.1.1.1, 203.0.113.5, 10.0.0.1", proxy)).toBe(
      "203.0.113.5",
    );
    expect(resolveClientIp("fd00::2", "2001:db8::7", proxy)).toBe("2001:db8::7");
  });

  it("ignores the header of an untrusted peer", () => {
    expect(resolveClientIp("203.0.113.9", "1.1.1.1", proxy)).toBe("203.0.113.9");
  });

  it("stops at the proxy when the header is missing, empty or malformed", () => {
    expect(resolveClientIp("10.0.0.1", undefined, proxy)).toBe("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", "", proxy)).toBe("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", "unknown", proxy)).toBe("10.0.0.1");
    expect(resolveClientIp("10.0.0.1", "203.0.113.5, garbage", proxy)).toBe("10.0.0.1");
    // Only proxies in the chain: the leftmost one is the best we know.
    expect(resolveClientIp("10.0.0.1", "172.16.0.9", proxy)).toBe("172.16.0.9");
  });
});

describe("isProxyEntry", () => {
  it("accepts IPs and CIDR ranges of both families", () => {
    for (const entry of ["10.0.0.1", "172.16.0.0/12", "::1", "fd00::/8", "0.0.0.0/0"]) {
      expect(isProxyEntry(entry)).toBe(true);
    }
    for (const entry of ["", "proxy", "10.0.0.0/33", "fd00::/129", "10.0.0.0/x", "10.0.0.1/8/8"]) {
      expect(isProxyEntry(entry)).toBe(false);
    }
  });
});

describe("clientIpMiddleware", () => {
  const app = new Hono()
    .use("*", clientIpMiddleware(trustedProxies(["10.0.0.1"])))
    .get("/", (c) => c.text(c.req.header(CLIENT_IP_HEADER) ?? "none"));
  const ask = async (peer: string | undefined, headers: Record<string, string> = {}) => {
    const env = peer ? { incoming: { socket: { remoteAddress: peer } } } : {};
    return (await app.request("/", { headers }, env)).text();
  };

  it("replaces a client-sent header with the resolved IP", async () => {
    expect(await ask("203.0.113.5", { [CLIENT_IP_HEADER]: "1.1.1.1" })).toBe("203.0.113.5");
    expect(await ask("10.0.0.1", { "x-forwarded-for": "1.1.1.1, 203.0.113.5" })).toBe(
      "203.0.113.5",
    );
  });

  it("sends none without a socket address", async () => {
    expect(await ask(undefined, { [CLIENT_IP_HEADER]: "1.1.1.1" })).toBe("none");
  });
});
