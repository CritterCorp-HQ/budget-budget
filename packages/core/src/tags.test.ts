import { describe, expect, it } from "vitest";
import {
  normalizeTagColor,
  randomTagColor,
  TAG_COLOR_PATTERN,
  TAG_COLORS,
  tagTextColor,
} from "./tags.ts";

describe("tag colours", () => {
  it("offers the 12 Mantine colours as lower-case hex", () => {
    expect(TAG_COLORS).toHaveLength(12);
    for (const color of TAG_COLORS) expect(color).toMatch(TAG_COLOR_PATTERN);
    expect(new Set(TAG_COLORS).size).toBe(12);
  });

  it("picks a random palette colour, also at the edges of the range", () => {
    expect(randomTagColor(() => 0)).toBe(TAG_COLORS[0]);
    expect(randomTagColor(() => 0.9999)).toBe(TAG_COLORS[11]);
    for (let i = 0; i < 50; i++) expect(TAG_COLORS).toContain(randomTagColor());
  });

  it("normalizes hex colours and rejects everything else", () => {
    expect(normalizeTagColor("#FA5252")).toBe("#fa5252");
    expect(normalizeTagColor(" #12b886 ")).toBe("#12b886");
    expect(normalizeTagColor("#fff")).toBeNull();
    expect(normalizeTagColor("fa5252")).toBeNull();
    expect(normalizeTagColor("#fa5252cc")).toBeNull();
    expect(normalizeTagColor("red")).toBeNull();
  });

  it("chooses black or white text by contrast", () => {
    expect(tagTextColor("#ffffff")).toBe("#000000");
    expect(tagTextColor("#000000")).toBe("#ffffff");
    expect(tagTextColor("#fab005")).toBe("#000000"); // yellow
    expect(tagTextColor("#82c91e")).toBe("#000000"); // lime
    expect(tagTextColor("#fd7e14")).toBe("#000000"); // orange
    expect(tagTextColor("#fa5252")).toBe("#ffffff"); // red
    expect(tagTextColor("#4c6ef5")).toBe("#ffffff"); // indigo
    expect(tagTextColor("#be4bdb")).toBe("#ffffff"); // grape
    expect(tagTextColor("garbage")).toBe("#ffffff");
  });
});
