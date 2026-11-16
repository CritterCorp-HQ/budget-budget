import { describe, expect, it } from "vitest";
import { evaluateAmount, isAmountFormula, MAX_FORMULA_LENGTH } from "./formula.ts";
import { parseAmountInput } from "./money.ts";

const de = (input: string, currency = "EUR") => evaluateAmount(input, currency, "de");
const en = (input: string, currency = "EUR") => evaluateAmount(input, currency, "en");

describe("plain amounts behave like parseAmountInput", () => {
  it.each([
    ["12,50", "de"],
    ["1.234,56", "de"],
    ["-3,5", "de"],
    ["+3,5", "de"],
    ["−3,5", "de"],
    ["12,-", "de"],
    ["12,--", "de"],
    ["12", "de"],
    [",5", "de"],
    ["1.234", "de"],
    ["1 234,56", "de"],
    ["€ 12,50", "de"],
    ["12,50 €", "de"],
    ["EUR 12,50", "de"],
    ["-€12,50", "de"],
    ["  12,50  ", "de"],
    ["1,234.56", "en"],
    ["12.50", "en"],
    ["1,234", "en"],
    ["1'234.56", "en"],
    ["-0", "de"],
    ["0", "de"],
  ])("%j in %s", (input, locale) => {
    expect(evaluateAmount(input, "EUR", locale)).toBe(parseAmountInput(input, "EUR", locale));
  });

  it.each([
    ["12.50", "de"],
    ["12,50", "en"],
    ["1.5", "de"],
    ["1,234,56", "de"],
    ["", "de"],
    ["   ", "de"],
    ["abc", "de"],
    ["12,5x", "de"],
    ["-", "de"],
    ["12,,50", "de"],
    ["1 23", "de"],
  ])("rejects %j in %s like parseAmountInput", (input, locale) => {
    expect(() => parseAmountInput(input, "EUR", locale)).toThrow(SyntaxError);
    expect(() => evaluateAmount(input, "EUR", locale)).toThrow(SyntaxError);
  });

  it("rejects too many decimals in a plain amount instead of rounding", () => {
    expect(() => de("12,505")).toThrow(RangeError);
    expect(() => en("12.505")).toThrow(RangeError);
    expect(() => en("12.5", "JPY")).toThrow(RangeError);
    expect(() => de("-12,505")).toThrow(RangeError);
  });

  it("rejects unsafe amounts", () => {
    expect(() => de("99999999999999999999")).toThrow(RangeError);
    expect(() => de("99999999999999 * 99999999999999")).toThrow(RangeError);
  });
});

describe("operators and precedence", () => {
  it("adds and subtracts", () => {
    expect(de("12,50 + 3,20")).toBe(1570);
    expect(de("12,50 - 3,20")).toBe(930);
    expect(de("12,50+3,20-1")).toBe(1470);
    expect(de("1 - 2 - 3")).toBe(-400); // left associative
  });
  it("multiplies and divides", () => {
    expect(de("2,50 * 4")).toBe(1000);
    expect(de("10 / 4")).toBe(250);
    expect(de("100 / 5 / 2")).toBe(1000); // left associative
    expect(de("2 * 3 * 4")).toBe(2400);
  });
  it("binds * and / tighter than + and -", () => {
    expect(de("2 + 3 * 4")).toBe(1400);
    expect(de("2 * 3 + 4")).toBe(1000);
    expect(de("10 - 6 / 2")).toBe(700);
    expect(de("10 - 2 * 3 + 4 / 2")).toBe(600);
  });
  it("accepts the typographic operators", () => {
    expect(de("12,50 − 2,50")).toBe(1000);
    expect(de("3 × 4")).toBe(1200);
    expect(de("12 ÷ 4")).toBe(300);
  });
  it("ignores whitespace", () => {
    expect(de("  12,50   +\t3,20 ")).toBe(1570);
    expect(de("12,50+3,20")).toBe(1570);
  });
});

describe("parentheses", () => {
  it("groups", () => {
    expect(de("(2 + 3) * 4")).toBe(2000);
    expect(de("2 * (3 + 4)")).toBe(1400);
    expect(de("((2 + 3)) * (4 - 1)")).toBe(1500);
    expect(de("(150,31 * 4) / 12")).toBe(5010);
  });
  it("rejects unbalanced or empty ones", () => {
    for (const input of ["(2 + 3", "2 + 3)", "()", "(", ")", "2 (3)", "(2)(3)", "((2)"]) {
      expect(() => de(input), input).toThrow(SyntaxError);
    }
  });
});

describe("unary signs", () => {
  it("negates", () => {
    expect(de("-5")).toBe(-500);
    expect(de("-5 + 8")).toBe(300);
    expect(de("8 + -5")).toBe(300);
    expect(de("8 - -5")).toBe(1300);
    expect(de("--5")).toBe(500);
    expect(de("-(2 + 3)")).toBe(-500);
    expect(de("2 * -3")).toBe(-600);
    expect(de("-2 * -3")).toBe(600);
    expect(de("+5 + +3")).toBe(800);
  });
  it("binds tighter than * and /", () => {
    expect(de("-6 / 4")).toBe(-150);
  });
  it("has no negative zero", () => {
    expect(Object.is(de("-0"), 0)).toBe(true);
    expect(Object.is(de("-0,001 * 1"), 0)).toBe(true);
    expect(Object.is(de("0 * -5"), 0)).toBe(true);
  });
});

describe("number formats", () => {
  it("reads German numbers with grouping", () => {
    expect(de("1.234,56 - 34")).toBe(120056);
    expect(de("1.234 + 1.000")).toBe(223400);
    expect(de("1 234,56 + 1")).toBe(123556);
    expect(de("1.234.567,89 - 1.234.567")).toBe(89);
  });
  it("reads English numbers with grouping", () => {
    expect(en("1,234.56 - 34")).toBe(120056);
    expect(en("12.50 + 3.20")).toBe(1570);
    expect(en("1,234 + 1,000")).toBe(223400);
    expect(en("1'234.56 + 1")).toBe(123556);
  });
  it("does not guess ambiguous numbers inside a formula either", () => {
    expect(() => de("12.50 + 1")).toThrow(SyntaxError);
    expect(() => en("12,50 + 1")).toThrow(SyntaxError);
    expect(() => de("1 + 1,234,56")).toThrow(SyntaxError);
  });
  it("accepts currency signs and the 12,- shorthand around operands", () => {
    expect(de("€ 12,50 + 3,50 €")).toBe(1600);
    expect(de("12,50 EUR + 3,50")).toBe(1600);
    expect(de("12,- + 3,-")).toBe(1500);
    expect(de("(12,-) * 2")).toBe(2400);
    expect(en("$12.50 + $3.50", "USD")).toBe(1600);
  });
  it("accepts a leading decimal separator", () => {
    expect(de(",5 + ,25")).toBe(75);
  });
  it("rejects stray digit groups", () => {
    expect(() => de("12 3 + 1")).toThrow(SyntaxError);
    expect(() => de("1 2")).toThrow(SyntaxError);
  });
  it("uses the currency's minor unit", () => {
    expect(en("1,000 + 234", "JPY")).toBe(1234);
    expect(en("10 / 4", "JPY")).toBe(3); // 2.5 rounds away from zero
    expect(en("1.234 + 1", "BHD")).toBe(2234);
  });
});

describe("exact arithmetic and rounding", () => {
  it("rounds once, at the end", () => {
    expect(de("10 / 3")).toBe(333);
    expect(de("20 / 3")).toBe(667);
    expect(de("10 / 3 * 3")).toBe(1000); // not 999: the quotient is not rounded
    expect(de("1 / 3 + 1 / 3 + 1 / 3")).toBe(100);
    expect(de("0,1 + 0,2")).toBe(30);
  });
  it("rounds half away from zero", () => {
    expect(de("0,005 * 1")).toBe(1);
    expect(de("-0,005 * 1")).toBe(-1);
    expect(de("0,015 * 1")).toBe(2);
    expect(de("-0,015 * 1")).toBe(-2);
    expect(de("0,004 * 1")).toBe(0);
    expect(de("1 / 8")).toBe(13); // 0,125
    expect(de("-1 / 8")).toBe(-13);
    expect(de("2,675 * 1")).toBe(268);
  });
  it("keeps extra decimals of operands inside a formula", () => {
    expect(de("0,333 * 3")).toBe(100); // 0,999 -> 1,00
    expect(de("12,505 + 0")).toBe(1251);
  });
  it("copes with big intermediate values", () => {
    expect(de("99999999999 * 99999999999 / 99999999999")).toBe(9999999999900);
  });
});

describe("errors", () => {
  it("rejects division by zero", () => {
    for (const input of ["1 / 0", "1 / (2 - 2)", "5 / 0,00", "1 / (1 - 1) + 3"]) {
      expect(() => de(input), input).toThrow(RangeError);
    }
    expect(de("0 / 5")).toBe(0);
  });
  it("rejects malformed input", () => {
    for (const input of [
      "",
      "+",
      "*",
      "1 +",
      "1 + * 2",
      "* 2",
      "/ 2",
      "1 2",
      "1 +/ 2",
      "1 ** 2",
      "1 ^ 2",
      "1 % 2",
      "2x3",
      "1 + a",
      "abc",
      "1 + ;",
      "1,2,3 + 1",
      "NaN",
      "1e3",
      "Infinity",
      "alert(1)",
      "1 + 2 )",
    ]) {
      expect(() => de(input), input).toThrow(SyntaxError);
    }
  });
  it("rejects too long input", () => {
    const terms = (MAX_FORMULA_LENGTH - 1) / 4;
    const longest = `1${" + 1".repeat(Math.floor(terms))}`;
    expect(longest.length).toBeLessThanOrEqual(MAX_FORMULA_LENGTH);
    expect(de(longest)).toBe(100 * (Math.floor(terms) + 1));
    expect(() => de(`${longest} + 1`)).toThrow(SyntaxError);
    expect(() => de("1".repeat(MAX_FORMULA_LENGTH + 1))).toThrow(SyntaxError);
  });
  it("does not run code", () => {
    expect(() => de("constructor")).toThrow(SyntaxError);
    expect(() => de("(function(){})()")).toThrow(SyntaxError);
    expect(() => de("__proto__")).toThrow(SyntaxError);
  });
});

describe("isAmountFormula", () => {
  it("tells calculations from plain amounts", () => {
    for (const input of ["10+5", "12,50 + 3", "(5)", "2 * 3", "5 - 3", "12 ÷ 4", "-(5)"]) {
      expect(isAmountFormula(input, "EUR", "de"), input).toBe(true);
    }
    for (const input of ["15", "-15,00", "+15", "€ 15,00", "15,00 €", "1.234,56", "12,-", ""]) {
      expect(isAmountFormula(input, "EUR", "de"), input).toBe(false);
    }
    expect(isAmountFormula("abc", "EUR", "de")).toBe(false);
    expect(isAmountFormula("1".repeat(MAX_FORMULA_LENGTH + 1), "EUR", "de")).toBe(false);
  });
});
