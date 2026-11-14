import { describe, expect, it } from "vitest";
import {
  addMonthsClamped,
  type FrequencyUnit,
  nextAfter,
  nextOccurrence,
  occurrencesThrough,
  type Recurrence,
} from "./recurrence.ts";

const rec = (
  start: string,
  unit: FrequencyUnit,
  interval = 1,
  endDate: string | null = null,
  nextDate = start,
): Recurrence => ({ anchorDate: start, nextDate, unit, interval, endDate });

describe("addMonthsClamped", () => {
  it("clamps to the end of shorter months", () => {
    expect(addMonthsClamped("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsClamped("2026-01-31", 3)).toBe("2026-04-30");
    expect(addMonthsClamped("2026-01-30", 1)).toBe("2026-02-28");
  });
  it("knows leap years", () => {
    expect(addMonthsClamped("2028-01-31", 1)).toBe("2028-02-29");
    expect(addMonthsClamped("2100-01-31", 1)).toBe("2100-02-28");
    expect(addMonthsClamped("2000-01-31", 1)).toBe("2000-02-29");
  });
  it("crosses years in both directions", () => {
    expect(addMonthsClamped("2026-11-15", 3)).toBe("2027-02-15");
    expect(addMonthsClamped("2026-01-15", -2)).toBe("2025-11-15");
    expect(addMonthsClamped("2026-01-15", -13)).toBe("2024-12-15");
    expect(addMonthsClamped("2026-12-31", 12)).toBe("2027-12-31");
    expect(addMonthsClamped("2026-03-10", 0)).toBe("2026-03-10");
  });
});

describe("nextOccurrence", () => {
  it("has none for a one-off schedule", () => {
    expect(nextOccurrence(rec("2026-03-10", "once"))).toBeNull();
  });
  it("steps days and weeks, also over month and year ends", () => {
    expect(nextOccurrence(rec("2026-03-10", "day"))).toBe("2026-03-11");
    expect(nextOccurrence(rec("2026-12-30", "day", 3))).toBe("2027-01-02");
    expect(nextOccurrence(rec("2026-03-10", "week"))).toBe("2026-03-17");
    expect(nextOccurrence(rec("2026-12-28", "week", 2))).toBe("2027-01-11");
    expect(nextOccurrence(rec("2028-02-25", "week"))).toBe("2028-03-03");
  });
  it("steps months and years", () => {
    expect(nextOccurrence(rec("2026-03-10", "month"))).toBe("2026-04-10");
    expect(nextOccurrence(rec("2026-11-10", "month", 3))).toBe("2027-02-10");
    expect(nextOccurrence(rec("2026-03-10", "year"))).toBe("2027-03-10");
    expect(nextOccurrence(rec("2026-03-10", "year", 2))).toBe("2028-03-10");
  });
  it("keeps the anchor day: no drift after a short month", () => {
    const jan = rec("2026-01-31", "month");
    expect(nextOccurrence(jan)).toBe("2026-02-28");
    expect(nextOccurrence({ ...jan, nextDate: "2026-02-28" })).toBe("2026-03-31");
    expect(nextOccurrence({ ...jan, nextDate: "2026-03-31" })).toBe("2026-04-30");
    expect(nextOccurrence({ ...jan, nextDate: "2026-04-30" })).toBe("2026-05-31");
  });
  it("keeps the anchor day with intervals", () => {
    const r = rec("2026-11-30", "month", 3);
    expect(nextOccurrence(r)).toBe("2027-02-28");
    expect(nextOccurrence({ ...r, nextDate: "2027-02-28" })).toBe("2027-05-30");
  });
  it("handles Feb 29 yearly", () => {
    const r = rec("2028-02-29", "year");
    expect(nextOccurrence(r)).toBe("2029-02-28");
    expect(nextOccurrence({ ...r, nextDate: "2031-02-28" })).toBe("2032-02-29");
    expect(nextOccurrence(rec("2028-02-29", "year", 4))).toBe("2032-02-29");
  });
  it("stops after the end date (inclusive)", () => {
    expect(nextOccurrence(rec("2026-03-10", "month", 1, "2026-04-10"))).toBe("2026-04-10");
    expect(nextOccurrence(rec("2026-03-10", "month", 1, "2026-04-09"))).toBeNull();
    expect(nextOccurrence(rec("2026-03-10", "week", 1, "2026-03-10"))).toBeNull();
  });
});

describe("occurrencesThrough", () => {
  it("returns nothing before the first occurrence", () => {
    expect(occurrencesThrough(rec("2026-03-10", "month"), "2026-03-09")).toEqual([]);
  });
  it("includes an occurrence on `until`", () => {
    expect(occurrencesThrough(rec("2026-03-10", "month"), "2026-03-10")).toEqual(["2026-03-10"]);
  });
  it("catches up all missed occurrences in order", () => {
    expect(occurrencesThrough(rec("2026-01-31", "month"), "2026-05-01")).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
    expect(occurrencesThrough(rec("2026-03-01", "week", 2), "2026-04-01")).toEqual([
      "2026-03-01",
      "2026-03-15",
      "2026-03-29",
    ]);
  });
  it("yields a one-off schedule once", () => {
    expect(occurrencesThrough(rec("2026-03-10", "once"), "2030-01-01")).toEqual(["2026-03-10"]);
  });
  it("respects the end date, also when the schedule starts after it", () => {
    expect(occurrencesThrough(rec("2026-03-10", "month", 1, "2026-05-10"), "2027-01-01")).toEqual([
      "2026-03-10",
      "2026-04-10",
      "2026-05-10",
    ]);
    expect(occurrencesThrough(rec("2026-06-10", "month", 1, "2026-05-10"), "2027-01-01")).toEqual(
      [],
    );
  });
  it("continues from a later nextDate of the same series", () => {
    expect(
      occurrencesThrough(rec("2026-01-31", "month", 1, null, "2026-02-28"), "2026-04-30"),
    ).toEqual(["2026-02-28", "2026-03-31", "2026-04-30"]);
  });
  it("caps the result", () => {
    expect(occurrencesThrough(rec("2026-01-01", "day"), "2026-12-31", 5)).toHaveLength(5);
  });
});

describe("nextAfter", () => {
  it("is the first occurrence after `until`", () => {
    expect(nextAfter(rec("2026-01-31", "month"), "2026-03-15")).toBe("2026-03-31");
    expect(nextAfter(rec("2026-03-10", "month"), "2026-03-09")).toBe("2026-03-10");
  });
  it("is null when the series is over", () => {
    expect(nextAfter(rec("2026-03-10", "once"), "2026-03-10")).toBeNull();
    expect(nextAfter(rec("2026-03-10", "month", 1, "2026-05-10"), "2026-12-01")).toBeNull();
  });
});
