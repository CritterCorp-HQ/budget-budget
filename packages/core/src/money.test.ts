import { describe, expect, it } from "vitest";
import { currencyExponent, formatMoney, parseDecimal } from "./money.ts";

describe("currencyExponent", () => {
  it("knows minor units per currency", () => {
    expect(currencyExponent("EUR")).toBe(2);
    expect(currencyExponent("JPY")).toBe(0);
    expect(currencyExponent("BHD")).toBe(3);
  });
});

describe("parseDecimal", () => {
  it.each([
    ["12.34", 1234],
    ["-12.5", -1250],
    ["+7", 700],
    ["0.10", 10],
    ["-0.00", 0],
    ["1234567.89", 123456789],
    ["12.3400", 1234],
  ])("parses %s", (input, expected) => {
    expect(parseDecimal(input, "EUR")).toBe(expected);
  });

  it("rejects precision the currency cannot represent", () => {
    expect(() => parseDecimal("1.234", "EUR")).toThrow(RangeError);
    expect(() => parseDecimal("1.5", "JPY")).toThrow(RangeError);
  });

  it("rejects garbage", () => {
    expect(() => parseDecimal("1,50", "EUR")).toThrow(SyntaxError);
    expect(() => parseDecimal("", "EUR")).toThrow(SyntaxError);
  });
});

describe("formatMoney", () => {
  it("formats minor units for display", () => {
    expect(formatMoney(-123456, "EUR", "de-DE")).toBe("-1.234,56 €");
  });
});
