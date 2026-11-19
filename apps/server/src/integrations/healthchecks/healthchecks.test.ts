import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { checkPingUrl, HealthcheckPinger, type PingFailure, testPing } from "./healthchecks.ts";
import { buildPolicy, NO_ALLOWLIST, type PingPolicy } from "./network-guard.ts";
import type { PingRequest, PingTransport, ResolvedAddress, Resolver } from "./transport.ts";

const PUBLIC: ResolvedAddress = { address: "93.184.216.34", family: 4 };
const resolveTo =
  (...addresses: ResolvedAddress[]): Resolver =>
  async () =>
    addresses;

/**
 * A transport that behaves like the real one where it matters: a host name is turned into an
 * address through the `lookup` hook it is given, and the request only goes out if that works.
 */
function fakeTransport(status = 200) {
  const requests: PingRequest[] = [];
  const transport: PingTransport = async (request) => {
    requests.push(request);
    if (!/^[\d.]+$|^\[/.test(request.url.hostname)) {
      await new Promise<void>((resolve, reject) => {
        request.lookup(request.url.hostname, { all: true }, ((error: Error | null) =>
          error ? reject(error) : resolve()) as never);
      });
    }
    return { status };
  };
  return { transport, requests };
}

function setup({
  url = "https://hc-ping.com/abc/",
  policy = NO_ALLOWLIST,
  resolve = resolveTo(PUBLIC),
  status = 200,
}: {
  url?: string;
  policy?: PingPolicy;
  resolve?: Resolver;
  status?: number;
} = {}) {
  const { transport, requests } = fakeTransport(status);
  const failures: PingFailure[] = [];
  const pinger = new HealthcheckPinger(url, {
    policy: () => policy,
    resolve,
    transport,
    onError: (failure) => failures.push(failure),
  });
  return { pinger, requests, failures };
}

describe("HealthcheckPinger", () => {
  it("pings start, success and fail with a run id", async () => {
    const { pinger, requests } = setup();
    const runId = randomUUID();

    await pinger.start(runId);
    await pinger.success(runId, "imported 3 transactions");
    await pinger.fail(runId, "consent expired");
    await pinger.log(runId, "note");

    expect(requests.map((r) => String(r.url))).toEqual([
      `https://hc-ping.com/abc/start?rid=${runId}`,
      `https://hc-ping.com/abc?rid=${runId}`,
      `https://hc-ping.com/abc/fail?rid=${runId}`,
      `https://hc-ping.com/abc/log?rid=${runId}`,
    ]);
    expect(requests[1]?.body).toBe("imported 3 transactions");
    expect(requests[0]?.body).toBeUndefined();
  });

  it("keeps a query string on the ping URL in place", async () => {
    const { pinger, requests } = setup({ url: "https://hc.example.com/ping/key/slug?create=1" });
    await pinger.start("run");
    expect(String(requests[0]?.url)).toBe(
      "https://hc.example.com/ping/key/slug/start?create=1&rid=run",
    );
  });

  it("truncates the body to the last 100 kB", async () => {
    const { pinger, requests } = setup();
    await pinger.success("run", `${"a".repeat(150_000)}END`);
    expect(Buffer.byteLength(requests[0]?.body ?? "")).toBe(100_000);
    expect(requests[0]?.body?.endsWith("END")).toBe(true);
  });

  it("answers ok for 2xx and failed for everything else, without redirects", async () => {
    for (const [status, outcome] of [
      [200, "ok"],
      [202, "ok"],
      [301, "failed"],
      [302, "failed"],
      [307, "failed"],
      [404, "failed"],
      [500, "failed"],
    ] as const) {
      const { pinger, failures } = setup({ status });
      expect(await pinger.success("run"), String(status)).toBe(outcome);
      expect(failures.length).toBe(outcome === "ok" ? 0 : 1);
    }
  });

  it("reports failures without URL, host or error text", async () => {
    const failures: PingFailure[] = [];
    const secretUrl = "https://hc.example.com/ping/SECRET-UUID";
    const refused = Object.assign(new Error(`connect ECONNREFUSED hc.example.com SECRET-UUID`), {
      code: "ECONNREFUSED",
    });
    const pinger = new HealthcheckPinger(secretUrl, {
      policy: () => NO_ALLOWLIST,
      transport: async () => {
        throw refused;
      },
      onError: (failure) => failures.push(failure),
    });
    expect(await pinger.success("run")).toBe("failed");
    expect(failures).toEqual([{ outcome: "failed", reason: "network", code: "ECONNREFUSED" }]);
    expect(JSON.stringify(failures)).not.toMatch(/SECRET|hc\.example/);
  });

  it("recognizes timeouts", async () => {
    const failures: PingFailure[] = [];
    const pinger = new HealthcheckPinger("https://hc.example.com/x", {
      policy: () => NO_ALLOWLIST,
      transport: async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      },
      onError: (failure) => failures.push(failure),
    });
    expect(await pinger.success("run")).toBe("failed");
    expect(failures).toEqual([{ outcome: "failed", reason: "timeout" }]);
  });

  it("never throws, even if the transport or the policy blows up", async () => {
    const onError = vi.fn();
    const broken = new HealthcheckPinger("https://hc.example.com/ping/abc", {
      policy: () => NO_ALLOWLIST,
      transport: async () => {
        throw new TypeError("offline");
      },
      onError,
    });
    await expect(broken.success("run")).resolves.toBe("failed");
    expect(onError).toHaveBeenCalledOnce();

    const noPolicy = new HealthcheckPinger("https://hc.example.com/ping/abc", {
      policy: () => {
        throw new Error("database down");
      },
      onError: () => {
        throw new Error("logger broke");
      },
    });
    await expect(noPolicy.success("run")).resolves.toBe("failed");
  });

  describe("rejects internal targets without sending anything", () => {
    it.each([
      "http://127.0.0.1:3000/",
      "http://localhost/",
      "http://updater:8080/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://2130706433/",
      "http://[::ffff:7f00:1]/",
      "ftp://hc.example.com/",
      "https://user:pw@hc.example.com/",
    ])("%s", async (url) => {
      const { pinger, requests, failures } = setup({ url });
      for (const send of [
        () => pinger.start("run"),
        () => pinger.success("run", "x"),
        () => pinger.fail("run"),
        () => pinger.log("run", "x"),
      ]) {
        expect(await send()).toBe("rejected");
      }
      expect(requests).toEqual([]);
      expect(failures.every((f) => f.reason === "address_not_allowed")).toBe(true);
    });
  });

  describe("checks what the host name resolves to at connect time", () => {
    it("rejects a name that resolves to a private address", async () => {
      for (const address of [
        "127.0.0.1",
        "10.0.0.7",
        "169.254.169.254",
        "::1",
        "::ffff:10.0.0.7",
      ]) {
        const { pinger, failures } = setup({
          resolve: resolveTo({ address, family: address.includes(":") ? 6 : 4 }),
        });
        expect(await pinger.success("run"), address).toBe("rejected");
        expect(failures).toEqual([{ outcome: "rejected", reason: "address_not_allowed" }]);
      }
    });

    it("rejects when any of several answers is private", async () => {
      const { pinger } = setup({
        resolve: resolveTo(PUBLIC, { address: "192.168.1.1", family: 4 }),
      });
      expect(await pinger.success("run")).toBe("rejected");
      const { pinger: v6 } = setup({
        resolve: resolveTo(PUBLIC, { address: "fd00::1", family: 6 }),
      });
      expect(await v6.success("run")).toBe("rejected");
    });

    it("rejects names that do not resolve, like private ones", async () => {
      const failing = setup({
        resolve: async () => {
          throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
        },
      });
      expect(await failing.pinger.success("run")).toBe("rejected");
      expect(await setup({ resolve: resolveTo() }).pinger.success("run")).toBe("rejected");
    });

    it("is safe against DNS rebinding between save and ping", async () => {
      // Public when the URL is saved, private when the ping goes out.
      let answer: ResolvedAddress = PUBLIC;
      const resolve: Resolver = async () => [answer];
      expect(await checkPingUrl("https://hc.example.com/x", NO_ALLOWLIST, resolve)).toBe("ok");
      answer = { address: "10.0.0.1", family: 4 };
      const { pinger, requests } = setup({ url: "https://hc.example.com/x", resolve });
      expect(await pinger.success("run")).toBe("rejected");
      expect(requests).toHaveLength(1); // reached the lookup, which refused to hand out an address
    });

    it("hands the transport only validated addresses, never resolves twice", async () => {
      const resolve = vi.fn<Resolver>().mockResolvedValue([PUBLIC]);
      const { pinger } = setup({ resolve });
      expect(await pinger.success("run")).toBe("ok");
      expect(resolve).toHaveBeenCalledTimes(1);
    });
  });

  describe("with an allowlist", () => {
    it("reaches an allowed host that resolves to the LAN", async () => {
      const policy = buildPolicy([{ kind: "host", value: "hc.home.lan" }]);
      const { pinger, requests } = setup({
        url: "http://hc.home.lan:8000/ping/abc",
        policy,
        resolve: resolveTo({ address: "192.168.1.20", family: 4 }),
      });
      expect(await pinger.success("run")).toBe("ok");
      expect(requests).toHaveLength(1);
    });

    it("reaches a single-label host that is allowed", async () => {
      const policy = buildPolicy([{ kind: "host", value: "healthchecks" }]);
      const { pinger } = setup({
        url: "http://healthchecks:8000/ping/abc",
        policy,
        resolve: resolveTo({ address: "172.18.0.5", family: 4 }),
      });
      expect(await pinger.success("run")).toBe("ok");
    });

    it("reaches an allowed network, by address or by name", async () => {
      const policy = buildPolicy([{ kind: "network", value: "192.168.1.0/24" }]);
      const byIp = setup({ url: "http://192.168.1.20:8000/ping/abc", policy });
      expect(await byIp.pinger.success("run")).toBe("ok");
      const byName = setup({
        url: "https://hc.example.com/ping/abc",
        policy,
        resolve: resolveTo({ address: "192.168.1.20", family: 4 }),
      });
      expect(await byName.pinger.success("run")).toBe("ok");
    });

    it("still rejects what the allowlist does not name", async () => {
      const policy = buildPolicy([
        { kind: "host", value: "hc.home.lan" },
        { kind: "network", value: "192.168.1.0/24" },
      ]);
      const cases: [string, ResolvedAddress[]][] = [
        ["http://hc.home.lan/x", [{ address: "169.254.169.254", family: 4 }]],
        ["http://other.home.lan/x", [{ address: "192.168.1.20", family: 4 }]],
        ["https://hc.example.com/x", [{ address: "192.168.2.20", family: 4 }]],
        ["https://hc.example.com/x", [PUBLIC, { address: "10.0.0.1", family: 4 }]],
        ["http://192.168.2.20/x", []],
        ["http://db/x", [{ address: "192.168.1.20", family: 4 }]],
      ];
      for (const [url, addresses] of cases) {
        const { pinger } = setup({ url, policy, resolve: resolveTo(...addresses) });
        expect(await pinger.success("run"), url).toBe("rejected");
      }
    });

    it("applies allowlist changes to the next ping", async () => {
      let policy = buildPolicy([{ kind: "network", value: "192.168.1.0/24" }]);
      const { transport } = fakeTransport();
      const pinger = new HealthcheckPinger("http://192.168.1.20/ping/abc", {
        policy: () => policy,
        transport,
      });
      expect(await pinger.success("run")).toBe("ok");
      policy = NO_ALLOWLIST;
      expect(await pinger.success("run")).toBe("rejected");
    });
  });
});

describe("checkPingUrl", () => {
  it("accepts public URLs", async () => {
    expect(await checkPingUrl("https://hc-ping.com/abc", NO_ALLOWLIST, resolveTo(PUBLIC))).toBe(
      "ok",
    );
    expect(await checkPingUrl("https://8.8.8.8/abc", NO_ALLOWLIST, async () => [])).toBe("ok");
  });

  it("answers invalid for syntax and rejected for addresses", async () => {
    const resolve = resolveTo(PUBLIC);
    expect(await checkPingUrl("nonsense", NO_ALLOWLIST, resolve)).toBe("invalid");
    expect(await checkPingUrl("ftp://hc.example.com", NO_ALLOWLIST, resolve)).toBe("invalid");
    expect(await checkPingUrl("http://10.0.0.1/", NO_ALLOWLIST, resolve)).toBe("rejected");
    expect(await checkPingUrl("http://localhost/", NO_ALLOWLIST, resolve)).toBe("rejected");
    expect(await checkPingUrl("http://0x7f.1/", NO_ALLOWLIST, resolve)).toBe("rejected");
  });

  it("resolves the name and checks every address", async () => {
    const privateAnswer = resolveTo({ address: "10.0.0.1", family: 4 });
    expect(await checkPingUrl("https://hc.example.com/x", NO_ALLOWLIST, privateAnswer)).toBe(
      "rejected",
    );
    expect(
      await checkPingUrl(
        "https://hc.example.com/x",
        NO_ALLOWLIST,
        resolveTo(PUBLIC, { address: "127.0.0.1", family: 4 }),
      ),
    ).toBe("rejected");
    const failing: Resolver = async () => {
      throw new Error("ENOTFOUND");
    };
    expect(await checkPingUrl("https://hc.example.com/x", NO_ALLOWLIST, failing)).toBe("rejected");
  });

  it("honors the allowlist", async () => {
    const policy = buildPolicy([{ kind: "host", value: "hc.home.lan" }]);
    const lan = resolveTo({ address: "192.168.1.20", family: 4 });
    expect(await checkPingUrl("http://hc.home.lan:8000/ping/x", policy, lan)).toBe("ok");
    expect(await checkPingUrl("http://hc.home.lan:8000/ping/x", NO_ALLOWLIST, lan)).toBe(
      "rejected",
    );
  });
});

describe("testPing", () => {
  const body = "test";

  it("answers ok quickly", async () => {
    const { pinger } = setup();
    const started = Date.now();
    expect(await testPing(pinger, "run", body, { timeoutMs: 300 })).toBe("ok");
    expect(Date.now() - started).toBeLessThan(250);
  });

  it("answers rejected right away", async () => {
    const { pinger } = setup({ url: "http://127.0.0.1/" });
    const started = Date.now();
    expect(await testPing(pinger, "run", body, { timeoutMs: 300 })).toBe("rejected");
    expect(Date.now() - started).toBeLessThan(250);
  });

  it("takes the same time for every kind of failure", async () => {
    const timeoutMs = 150;
    const refused = new HealthcheckPinger("https://hc.example.com/x", {
      policy: () => NO_ALLOWLIST,
      transport: async () => {
        throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
      },
    });
    const badStatus = setup({ status: 503 }).pinger;
    for (const pinger of [refused, badStatus]) {
      const started = Date.now();
      expect(await testPing(pinger, "run", body, { timeoutMs })).toBe("failed");
      expect(Date.now() - started).toBeGreaterThanOrEqual(timeoutMs - 10);
    }
  });
});
