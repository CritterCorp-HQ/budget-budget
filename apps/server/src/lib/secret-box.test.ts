import { describe, expect, it } from "vitest";
import { SecretBox } from "./secret-box.ts";

const secret = "a".repeat(32);

describe("SecretBox", () => {
  it("round-trips", () => {
    const box = new SecretBox(secret);
    const sealed = box.seal("-----BEGIN PRIVATE KEY-----");
    expect(sealed).not.toContain("PRIVATE");
    expect(box.open(sealed)).toBe("-----BEGIN PRIVATE KEY-----");
  });

  it("uses a fresh IV every time", () => {
    const box = new SecretBox(secret);
    expect(box.seal("x")).not.toBe(box.seal("x"));
  });

  it("fails with a different APP_SECRET", () => {
    const sealed = new SecretBox(secret).seal("x");
    expect(() => new SecretBox("b".repeat(32)).open(sealed)).toThrow();
  });
});
