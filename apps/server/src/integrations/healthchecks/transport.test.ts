/**
 * The real transport against a throw-away HTTP server on the loopback interface (no network
 * leaves the machine). Name resolution is faked: `hc.example.com` "resolves" to whatever the
 * test says, so we can watch the connect-time check with real sockets.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HealthcheckPinger, type PingFailure } from "./healthchecks.ts";
import { buildPolicy, NO_ALLOWLIST, type PingPolicy } from "./network-guard.ts";
import {
  AddressNotAllowedError,
  guardedLookup,
  type ResolvedAddress,
  type Resolver,
} from "./transport.ts";

interface Seen {
  method: string | undefined;
  url: string | undefined;
  host: string | undefined;
  body: string;
}

let server: http.Server;
let port: number;
let seen: Seen[];
let behavior: (req: http.IncomingMessage, res: http.ServerResponse) => void;
const sockets = new Set<import("node:net").Socket>();

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({
        method: req.method,
        url: req.url,
        host: req.headers.host,
        body: Buffer.concat(chunks).toString(),
      });
      behavior(req, res);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
});
beforeEach(() => {
  seen = [];
  behavior = (_req, res) => res.end("OK");
});

const LOOPBACK: ResolvedAddress = { address: "127.0.0.1", family: 4 };
const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const resolveTo =
  (...addresses: ResolvedAddress[]): Resolver =>
  async () =>
    addresses;
const allowLoopback = buildPolicy([{ kind: "network", value: "127.0.0.0/8" }]);

function pinger(
  url: string,
  {
    policy = NO_ALLOWLIST,
    resolve = resolveTo(LOOPBACK),
    timeoutMs = 2000,
  }: { policy?: PingPolicy; resolve?: Resolver; timeoutMs?: number } = {},
) {
  const failures: PingFailure[] = [];
  const instance = new HealthcheckPinger(url, {
    policy: () => policy,
    resolve,
    timeoutMs,
    onError: (failure) => failures.push(failure),
  });
  return { instance, failures };
}

describe("real transport", () => {
  it("posts to the address the allowlist let through, with the host name in the Host header", async () => {
    const { instance, failures } = pinger(`http://hc.example.com:${port}/ping/abc`, {
      policy: allowLoopback,
    });
    expect(await instance.success("run-1", "all good")).toBe("ok");
    expect(failures).toEqual([]);
    expect(seen).toEqual([
      {
        method: "POST",
        url: "/ping/abc?rid=run-1",
        host: `hc.example.com:${port}`,
        body: "all good",
      },
    ]);
  });

  it("never connects when the name resolves to a disallowed address", async () => {
    const { instance, failures } = pinger(`http://hc.example.com:${port}/ping/abc`);
    expect(await instance.success("run-1")).toBe("rejected");
    expect(failures).toEqual([{ outcome: "rejected", reason: "address_not_allowed" }]);
    expect(seen).toEqual([]);
  });

  it("checks every address of the answer, a public one does not vouch for a private one", async () => {
    const { instance } = pinger(`http://hc.example.com:${port}/x`, {
      resolve: resolveTo(PUBLIC, LOOPBACK),
    });
    expect(await instance.success("run")).toBe("rejected");
    expect(seen).toEqual([]);
  });

  it("does not connect to a loopback IP literal without an allowlist entry", async () => {
    for (const url of [
      `http://127.0.0.1:${port}/x`,
      `http://0x7f.1:${port}/x`,
      `http://2130706433:${port}/x`,
      `http://[::ffff:127.0.0.1]:${port}/x`,
      `http://localhost:${port}/x`,
    ]) {
      const { instance } = pinger(url);
      expect(await instance.success("run"), url).toBe("rejected");
    }
    expect(seen).toEqual([]);
  });

  it("reaches an allowlisted IP literal", async () => {
    const { instance } = pinger(`http://127.0.0.1:${port}/x`, { policy: allowLoopback });
    expect(await instance.success("run")).toBe("ok");
    expect(seen).toHaveLength(1);
  });

  it("treats redirects as failures and never follows them", async () => {
    const target = http.createServer((req, res) => {
      seen.push({ method: req.method, url: `target${req.url}`, host: req.headers.host, body: "" });
      res.end("OK");
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const targetPort = (target.address() as AddressInfo).port;
    try {
      for (const status of [301, 302, 303, 307, 308]) {
        seen = [];
        behavior = (_req, res) => {
          res.writeHead(status, { location: `http://127.0.0.1:${targetPort}/internal` });
          res.end();
        };
        // Even an allowlisted host cannot be used as a stepping stone.
        const { instance, failures } = pinger(`http://hc.example.com:${port}/ping/abc`, {
          policy: buildPolicy([
            { kind: "host", value: "hc.example.com" },
            { kind: "network", value: "127.0.0.0/8" },
          ]),
        });
        expect(await instance.success("run"), String(status)).toBe("failed");
        expect(failures).toEqual([{ outcome: "failed", reason: "http_status", status }]);
        expect(seen.map((s) => s.url)).toEqual(["/ping/abc?rid=run"]);
      }
    } finally {
      await new Promise((resolve) => target.close(resolve));
    }
  });

  it("answers failed for error statuses", async () => {
    behavior = (_req, res) => {
      res.statusCode = 500;
      res.end("boom");
    };
    const { instance, failures } = pinger(`http://hc.example.com:${port}/x`, {
      policy: allowLoopback,
    });
    expect(await instance.success("run")).toBe("failed");
    expect(failures).toEqual([{ outcome: "failed", reason: "http_status", status: 500 }]);
  });

  it("does not wait for or read an endless response body", async () => {
    let timer: NodeJS.Timeout | undefined;
    let closed = false;
    behavior = (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.on("close", () => {
        closed = true;
        clearInterval(timer);
      });
      timer = setInterval(() => res.write("x".repeat(65_536)), 1);
    };
    const { instance } = pinger(`http://hc.example.com:${port}/x`, { policy: allowLoopback });
    const started = Date.now();
    expect(await instance.success("run")).toBe("ok");
    expect(Date.now() - started).toBeLessThan(1500);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(closed).toBe(true);
    clearInterval(timer);
  });

  it("gives up at the deadline", async () => {
    behavior = () => {}; // never answers
    const { instance, failures } = pinger(`http://hc.example.com:${port}/x`, {
      policy: allowLoopback,
      timeoutMs: 150,
    });
    const started = Date.now();
    expect(await instance.success("run")).toBe("failed");
    expect(Date.now() - started).toBeLessThan(1500);
    expect(failures).toMatchObject([{ outcome: "failed", reason: "timeout" }]);
  });

  it("reports a refused connection as plain failure", async () => {
    const closedPort = await new Promise<number>((resolve) => {
      const probe = http.createServer().listen(0, "127.0.0.1", () => {
        const { port: p } = probe.address() as AddressInfo;
        probe.close(() => resolve(p));
      });
    });
    const { instance, failures } = pinger(`http://127.0.0.1:${closedPort}/x`, {
      policy: allowLoopback,
    });
    expect(await instance.success("run")).toBe("failed");
    expect(failures[0]).toMatchObject({ outcome: "failed", reason: "network" });
  });
});

describe("guardedLookup", () => {
  const lookup = (
    resolve: Resolver,
    options: { all?: boolean; family?: number } = {},
    policy: PingPolicy = NO_ALLOWLIST,
    hostAllowed = false,
  ) =>
    new Promise<{ error: unknown; result: unknown }>((resolvePromise) => {
      guardedLookup(resolve, policy, hostAllowed)("hc.example.com", options, ((
        error: unknown,
        result: unknown,
        family?: number,
      ) =>
        resolvePromise({
          error,
          result: family === undefined ? result : { address: result, family },
        })) as never);
    });

  it("returns all validated addresses when asked for all (happy eyeballs)", async () => {
    const v6: ResolvedAddress = { address: "2606:4700:4700::1111", family: 6 };
    const { error, result } = await lookup(resolveTo(PUBLIC, v6), { all: true });
    expect(error).toBeNull();
    expect(result).toEqual([PUBLIC, v6]);
  });

  it("returns a single address otherwise, honoring the requested family", async () => {
    const v6: ResolvedAddress = { address: "2606:4700:4700::1111", family: 6 };
    expect((await lookup(resolveTo(PUBLIC, v6))).result).toEqual(PUBLIC);
    expect((await lookup(resolveTo(PUBLIC, v6), { family: 6 })).result).toEqual(v6);
  });

  it("fails with AddressNotAllowedError for disallowed, empty and failed answers", async () => {
    const failing: Resolver = async () => {
      throw new Error("ENOTFOUND");
    };
    for (const resolve of [
      resolveTo(LOOPBACK),
      resolveTo(PUBLIC, LOOPBACK),
      resolveTo(),
      failing,
    ]) {
      const { error } = await lookup(resolve, { all: true });
      expect(error).toBeInstanceOf(AddressNotAllowedError);
    }
  });

  it("applies the allowlist", async () => {
    const lan: ResolvedAddress = { address: "192.168.1.20", family: 4 };
    const byNetwork = buildPolicy([{ kind: "network", value: "192.168.1.0/24" }]);
    expect((await lookup(resolveTo(lan), {}, byNetwork)).error).toBeNull();
    expect((await lookup(resolveTo(lan), {}, NO_ALLOWLIST, true)).error).toBeNull();
    expect((await lookup(resolveTo(lan), {})).error).toBeInstanceOf(AddressNotAllowedError);
  });
});
