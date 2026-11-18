import { describe, expect, it } from "vitest";
import { executedRows } from "./client.ts";

describe("executedRows", () => {
  it("reads both driver shapes", () => {
    // postgres-js (production) returns an array, PGlite (tests) `{ rows }`.
    expect(executedRows([{ n: 1 }])).toEqual([{ n: 1 }]);
    expect(executedRows({ rows: [{ n: 1 }] })).toEqual([{ n: 1 }]);
    expect(executedRows({})).toEqual([]);
  });
});
