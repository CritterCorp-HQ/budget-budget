import { describe, expect, it } from "vitest";
import type { MonthKey } from "./month.ts";
import { presetRange } from "./report-presets.ts";

const m = (s: string) => s as MonthKey;

describe("presetRange", () => {
  it("resolves presets relative to the current month", () => {
    const now = m("2026-11");
    expect(presetRange("default", now)).toEqual({ from: "2026-05", to: "2026-11" });
    expect(presetRange("thisMonth", now)).toEqual({ from: "2026-11", to: "2026-11" });
    expect(presetRange("last3", now)).toEqual({ from: "2026-09", to: "2026-11" });
    expect(presetRange("last12", m("2026-02"))).toEqual({ from: "2025-03", to: "2026-02" });
    expect(presetRange("thisYear", now)).toEqual({ from: "2026-01", to: "2026-11" });
    expect(presetRange("lastYear", now)).toEqual({ from: "2025-01", to: "2025-12" });
  });
});
