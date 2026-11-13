import { describe, expect, it } from "vitest";
import { currencyExponent, formatMoney, parseAmountInput, parseDecimal } from "./money.ts";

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

describe("parseAmountInput", () => {
  it.each([
    // German
    ["12,50", "de", 1250],
    ["1.234,56", "de", 123456],
    ["-3,5", "de", -350],
    ["12", "de", 1200],
    ["12,-", "de", 1200],
    ["12,--", "de", 1200],
    ["12.-", "de", 1200],
    ["-12,-", "de", -1200],
    ["0,05", "de", 5],
    [",5", "de", 50],
    ["12,", "de", 1200],
    ["1.234", "de", 123400],
    ["1.234.567", "de", 123456700],
    ["1.234.567,89", "de", 123456789],
    ["1 234,56", "de", 123456],
    ["1 234,56", "de", 123456],
    ["1,234.56", "de", 123456], // both separators: the last one is the decimal point
    // English
    ["12.50", "en", 1250],
    ["1,234.56", "en", 123456],
    ["1,234", "en", 123400],
    ["-.5", "en", -50],
    ["12.-", "en", 1200],
    ["1.234,56", "en", 123456],
    // Decorations
    ["  12,50  ", "de", 1250],
    ["12,50 €", "de", 1250],
    ["€ 12,50", "de", 1250],
    ["-€12,50", "de", -1250],
    ["€-12,50", "de", -1250],
    ["- 12,50", "de", -1250],
    ["+12,50", "de", 1250],
    ["−12,50", "de", -1250],
    ["12,50 EUR", "de", 1250],
    ["eur 12,50", "de", 1250],
    ["-0", "de", 0],
  ])("parses %j in %s as %d", (input, locale, expected) => {
    expect(parseAmountInput(input, "EUR", locale)).toBe(expected);
  });

  it("is exact", () => {
    expect(parseAmountInput("0,29", "EUR", "de")).toBe(29);
    expect(parseAmountInput("1.005,10", "EUR", "de")).toBe(100510);
    expect(parseAmountInput("12,500", "EUR", "de")).toBe(1250);
  });

  it("handles other currencies", () => {
    expect(parseAmountInput("1,234", "JPY", "en")).toBe(1234);
    expect(parseAmountInput("¥1,234", "JPY", "en")).toBe(1234);
    expect(parseAmountInput("$12.50", "USD", "en-US")).toBe(1250);
  });

  it.each([
    ["12.50", "de"],
    ["12,50", "en"],
    ["1.5", "de"],
    ["1.2345", "de"],
    ["1,234,56", "de"],
    ["1,2,3", "de"],
    ["1.2.3", "en"],
    ["1.23.456", "de"],
    ["12.345.67", "de"],
    ["1.234,56,7", "de"],
    ["12 50", "de"],
    ["12,-,-", "de"],
    ["--5", "de"],
    ["5-", "de"],
    ["abc", "de"],
    ["12 euro", "de"],
    ["1e3", "de"],
    ["", "de"],
    ["  ", "de"],
    ["€", "de"],
    ["-", "de"],
    [",", "de"],
    ["12,,50", "de"],
  ])("rejects ambiguous or invalid input %j in %s", (input, locale) => {
    expect(() => parseAmountInput(input, "EUR", locale)).toThrow(SyntaxError);
  });

  it("rejects too many decimals for the currency", () => {
    expect(() => parseAmountInput("12,505", "EUR", "de")).toThrow(RangeError);
    expect(() => parseAmountInput("12.505", "EUR", "en")).toThrow(RangeError);
    expect(() => parseAmountInput("12.5", "JPY", "en")).toThrow(RangeError);
  });

  it("rejects unsafe amounts", () => {
    expect(() => parseAmountInput("99999999999999999999", "EUR", "de")).toThrow(RangeError);
  });
});

describe("formatMoney", () => {
  it("formats minor units for display", () => {
    expect(formatMoney(-123456, "EUR", "de-DE")).toBe("-1.234,56 €");
  });
});
