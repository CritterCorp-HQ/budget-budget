import { describe, expect, it } from "vitest";
import { cronFor } from "./scheduler.ts";

const id = "6f1c0e0a-0000-4000-8000-000000000001";

describe("cronFor", () => {
  it("is null when off", () => expect(cronFor("off", id)).toBeNull());

  it("syncs at the hours of each schedule with a stable spread minute", () => {
    const [m = ""] = (cronFor("daily", id) ?? "").split(" ");
    expect(Number(m)).toBeGreaterThanOrEqual(0);
    expect(Number(m)).toBeLessThan(15);
    expect(cronFor("daily", id)).toBe(`${m} 6 * * *`);
    expect(cronFor("twice_daily", id)).toBe(`${m} 6,18 * * *`);
    expect(cronFor("four_times_daily", id)).toBe(`${m} 0,6,12,18 * * *`);
  });
});
