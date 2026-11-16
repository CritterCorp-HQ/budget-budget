import { describe, expect, it } from "vitest";
import { countCategories, filterGroups, matchesFilter, parseFilterParam } from "./filter.ts";

const rows = {
  over: { available: -500, target: null },
  needy: { available: 1000, target: { needed: 2000 } },
  both: { available: -100, target: { needed: 300 } },
  funded: { available: 5000, target: { needed: 0 } },
  plain: { available: 300 },
  zero: { available: 0, target: null },
};

const matching = (filter: Parameters<typeof matchesFilter>[0]) =>
  Object.entries(rows)
    .filter(([, row]) => matchesFilter(filter, row))
    .map(([id]) => id);

describe("matchesFilter", () => {
  it("matches everything for all, nothing else for a category without a row", () => {
    expect(matchesFilter("all", undefined)).toBe(true);
    expect(matchesFilter("shortfall", undefined)).toBe(false);
    expect(matching("all")).toHaveLength(6);
  });

  it("overspent: available below zero", () => {
    expect(matching("overspent")).toEqual(["over", "both"]);
  });

  it("underfunded: the target still needs money", () => {
    expect(matching("underfunded")).toEqual(["needy", "both"]);
  });

  it("shortfall: overspent or underfunded", () => {
    expect(matching("shortfall")).toEqual(["over", "needy", "both"]);
  });

  it("available: money left, zero does not count", () => {
    expect(matching("available")).toEqual(["needy", "funded", "plain"]);
  });
});

describe("filterGroups", () => {
  const groups = [
    { id: "g1", categories: [{ id: "over" }, { id: "funded" }] },
    { id: "g2", categories: [{ id: "plain" }, { id: "zero" }] },
    { id: "g3", categories: [{ id: "needy", hidden: true }] },
    { id: "g4", categories: [] },
  ];

  it("returns the groups untouched without a filter", () => {
    expect(filterGroups(groups, "all", rows, false)).toBe(groups);
  });

  it("drops non-matching categories and groups left empty", () => {
    const result = filterGroups(groups, "shortfall", rows, false);
    expect(result).toEqual([{ id: "g1", categories: [{ id: "over" }] }]);
    expect(countCategories(result)).toBe(1);
  });

  it("includes hidden categories only when they are shown", () => {
    expect(filterGroups(groups, "underfunded", rows, true).map((g) => g.id)).toEqual(["g3"]);
    expect(filterGroups(groups, "underfunded", rows, false)).toEqual([]);
  });
});

describe("parseFilterParam", () => {
  it("accepts the known filters except the default", () => {
    expect(parseFilterParam("shortfall")).toBe("shortfall");
    expect(parseFilterParam("all")).toBeUndefined();
    expect(parseFilterParam("nope")).toBeUndefined();
    expect(parseFilterParam(3)).toBeUndefined();
  });
});
