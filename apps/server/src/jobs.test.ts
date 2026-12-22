import type { PgBoss } from "pg-boss";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { createBackgroundJobs } from "./jobs.ts";

function fixture(enabled?: string) {
  const config = loadConfig({
    DATABASE_URL: "postgres://localhost/test",
    APP_SECRET: "x".repeat(32),
    BACKGROUND_JOBS: enabled,
  });
  const boss = {
    on: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    createQueue: vi.fn(),
    schedule: vi.fn(),
  };
  const factory = vi.fn(() => boss as unknown as PgBoss);
  const jobs = createBackgroundJobs(config, { error: vi.fn() }, factory);
  return { boss, jobs, factory };
}

it("starts on first registration and drains workers on shutdown", async () => {
  const { jobs, boss, factory } = fixture();
  expect(factory).not.toHaveBeenCalled();
  const result = await jobs.register(
    "reports",
    async (worker) => {
      expect(boss.start).toHaveBeenCalledOnce();
      await worker.createQueue("reports");
      await worker.schedule("reports", "0 * * * *");
      return "queued";
    },
    () => "local",
  );
  expect(result).toBe("queued");
  expect(boss.schedule).toHaveBeenCalledWith("reports", "0 * * * *");
  await jobs.stop();
  expect(boss.stop).toHaveBeenCalledWith({ graceful: true, timeout: 10000 });
});

it("disables timers and database workers in the demo", async () => {
  const { jobs, factory } = fixture("false");
  expect(
    await jobs.register(
      "reports",
      async () => true,
      (scheduled) => scheduled,
    ),
  ).toBe(false);
  expect(factory).not.toHaveBeenCalled();
});

it("stops partially registered workers before enabling local schedules", async () => {
  const { jobs, boss } = fixture();
  const cleanup = vi.fn();
  await jobs.register(
    "reports",
    async () => {
      throw new Error("schedule failed");
    },
    (scheduled, onStop) => {
      expect(boss.stop).toHaveBeenCalledOnce();
      expect(scheduled).toBe(true);
      onStop(cleanup);
    },
  );
  await jobs.stop();
  expect(cleanup).toHaveBeenCalledOnce();
});
