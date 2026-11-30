import { describe, expect, it } from "vitest";
import { MAX_WORKSPACE_NAME_LENGTH, normalizeWorkspaceName } from "./workspace.ts";

describe("normalizeWorkspaceName", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeWorkspaceName("  Our   home \t")).toBe("Our home");
  });

  it("returns null for blank names", () => {
    expect(normalizeWorkspaceName(" \n ")).toBeNull();
  });

  it("cuts names at the maximum length", () => {
    expect(normalizeWorkspaceName("x".repeat(200))).toHaveLength(MAX_WORKSPACE_NAME_LENGTH);
  });
});
