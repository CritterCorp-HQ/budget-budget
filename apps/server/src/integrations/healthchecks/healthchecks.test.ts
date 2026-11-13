import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { HealthcheckPinger } from "./healthchecks.ts";

describe("HealthcheckPinger", () => {
  it("pings start, success and fail with a run id", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response("OK"));
    const pinger = new HealthcheckPinger("https://hc-ping.com/abc/", { fetch });
    const runId = randomUUID();

    await pinger.start(runId);
    await pinger.success(runId, "imported 3 transactions");
    await pinger.fail(runId, "consent expired");

    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([
      `https://hc-ping.com/abc/start?rid=${runId}`,
      `https://hc-ping.com/abc?rid=${runId}`,
      `https://hc-ping.com/abc/fail?rid=${runId}`,
    ]);
    expect(fetch.mock.calls[1]?.[1]?.body).toBe("imported 3 transactions");
  });

  it("never throws, even if Healthchecks is unreachable", async () => {
    const onError = vi.fn();
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new TypeError("offline"));
    const pinger = new HealthcheckPinger("https://hc.example.com/ping/key/import", {
      fetch,
      onError,
    });

    await expect(pinger.success("run")).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledOnce();
  });
});
