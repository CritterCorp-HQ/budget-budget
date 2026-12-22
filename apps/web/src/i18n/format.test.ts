import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { useFormat } from "./format.ts";

it("formats past and future times relative to a fixed instant", () => {
  const { result } = renderHook(() => useFormat());
  const relative = (seconds: number) => result.current.relative(new Date(seconds * 1000), 0);
  expect(relative(0)).toBe("jetzt");
  expect(relative(-300)).toBe("vor 5 Minuten");
  expect(relative(7200)).toBe("in 2 Stunden");
  expect(relative(-86400)).toBe("gestern");
});
