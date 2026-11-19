import { describe, expect, it } from "vitest";
import { parseTagsParam, tagsParam } from "./filter.ts";

const a = "0b0f8d0e-4c5f-4d6a-9d57-0d2f6f3a1a11";
const b = "9a1c2e3f-1111-4222-8333-444455556666";

describe("tag filter search parameter", () => {
  it("reads comma-separated ids and drops everything else", () => {
    expect(parseTagsParam(`${a},${b}`)).toEqual([a, b]);
    expect(parseTagsParam(`${a},nope,,${a.toUpperCase()}`)).toEqual([a]);
    expect(parseTagsParam("")).toEqual([]);
    expect(parseTagsParam(undefined)).toEqual([]);
    expect(parseTagsParam(42)).toEqual([]);
  });

  it("writes ids back, nothing for no filter", () => {
    expect(tagsParam([a, b])).toBe(`${a},${b}`);
    expect(tagsParam([])).toBeUndefined();
  });
});
