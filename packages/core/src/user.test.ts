import { describe, expect, it } from "vitest";
import { MAX_USER_NAME_LENGTH, normalizeUserName } from "./user.ts";

describe("normalizeUserName", () => {
  it("trims and collapses whitespace", () => {
    expect(normalizeUserName("  Olga \t\n Owner ")).toBe("Olga Owner");
  });

  it("refuses blank and too long names", () => {
    expect(normalizeUserName(" \n ")).toBeNull();
    expect(normalizeUserName("x".repeat(MAX_USER_NAME_LENGTH))).toHaveLength(MAX_USER_NAME_LENGTH);
    expect(normalizeUserName("x".repeat(MAX_USER_NAME_LENGTH + 1))).toBeNull();
  });

  it("refuses control characters and bidirectional overrides", () => {
    expect(normalizeUserName("Olga\u0000")).toBeNull();
    expect(normalizeUserName("Olga‮renwo")).toBeNull();
    expect(normalizeUserName("Olga⁦x⁩")).toBeNull();
  });

  it("keeps letters, marks and emoji", () => {
    expect(normalizeUserName("Zoë 👩‍💻")).toBe("Zoë 👩‍💻");
  });
});
