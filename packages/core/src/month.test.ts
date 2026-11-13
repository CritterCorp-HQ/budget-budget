import { describe, expect, it } from "vitest";
import { addMonths, isMonthKey, monthKeyOf } from "./month.ts";

describe("month keys", () => {
  it("validates", () => {
    expect(isMonthKey("2026-11")).toBe(true);
    expect(isMonthKey("2026-13")).toBe(false);
    expect(isMonthKey("2026-1")).toBe(false);
  });

  it("derives from dates in UTC", () => {
    expect(monthKeyOf(new Date("2026-11-30T23:59:59Z"))).toBe("2026-11");
  });

  it("adds months across year boundaries", () => {
    expect(addMonths("2026-11", 2)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-05", -17)).toBe("2024-12");
  });
});
