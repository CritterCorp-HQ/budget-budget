import { describe, expect, it } from "vitest";
import {
  applyLayout,
  arrayMove,
  containerOf,
  type Layout,
  layoutOf,
  moveToContainer,
} from "./reorder.ts";

const list = {
  groups: [
    {
      id: "g1",
      sortOrder: 0,
      categories: [
        { id: "a", sortOrder: 0 },
        { id: "b", sortOrder: 1 },
      ],
    },
    { id: "g2", sortOrder: 1, categories: [{ id: "x", sortOrder: 0 }] },
    { id: "g3", sortOrder: 2, categories: [] },
  ],
};

describe("reorder helpers", () => {
  it("round-trips a listing through its layout", () => {
    expect(applyLayout(list, layoutOf(list))).toEqual(list);
  });

  it("applies group and category order and renumbers sortOrder", () => {
    const layout: Layout = {
      groups: ["g2", "g1", "g3"],
      categories: { g1: ["b", "a"], g2: ["x"], g3: [] },
    };
    const next = applyLayout(list, layout);
    expect(next.groups.map((g) => [g.id, g.sortOrder])).toEqual([
      ["g2", 0],
      ["g1", 1],
      ["g3", 2],
    ]);
    expect(next.groups[1]?.categories.map((c) => [c.id, c.sortOrder])).toEqual([
      ["b", 0],
      ["a", 1],
    ]);
  });

  it("moves a category into another group at the edge it came from", () => {
    const layout = layoutOf(list);
    expect(containerOf(layout, "a")).toBe("g1");
    // Down onto the header of g2: start. Onto the empty g3: the only place.
    expect(moveToContainer(layout, "a", "g2", false).categories).toMatchObject({
      g1: ["b"],
      g2: ["a", "x"],
    });
    expect(moveToContainer(layout, "a", "g3", false).categories).toMatchObject({ g3: ["a"] });
    // Up onto g1 from g2: end.
    expect(moveToContainer(layout, "x", "g1", false).categories).toMatchObject({
      g1: ["a", "b", "x"],
      g2: [],
    });
    // Onto a category: before or after it.
    expect(moveToContainer(layout, "x", "a", false).categories.g1).toEqual(["x", "a", "b"]);
    expect(moveToContainer(layout, "x", "a", true).categories.g1).toEqual(["a", "x", "b"]);
    // Same group: unchanged.
    expect(moveToContainer(layout, "a", "b", true)).toBe(layout);
  });

  it("moves array items", () => {
    expect(arrayMove(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
  });
});
