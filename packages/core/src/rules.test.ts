import { describe, expect, it } from "vitest";
import { applyRules, normalizeRuleText, type Rule, ruleMatches } from "./rules.ts";

const rule = (overrides: Partial<Rule>): Rule => ({
  id: "r",
  field: "payee",
  operator: "contains",
  value: "rewe",
  amount: null,
  setPayeeId: null,
  setCategoryId: null,
  ...overrides,
});
const subject = { payee: "REWE  Markt GmbH", memo: "SAGT DANKE 4711", amount: -1234 };

describe("normalizeRuleText", () => {
  it("lowercases and collapses whitespace", () => {
    expect(normalizeRuleText("  REWE \t Markt\n")).toBe("rewe markt");
  });
});

describe("ruleMatches", () => {
  it("supports contains, equals and starts_with, case-insensitively", () => {
    expect(ruleMatches(rule({ value: "MARKT" }), subject)).toBe(true);
    expect(ruleMatches(rule({ operator: "equals", value: "rewe markt gmbh" }), subject)).toBe(true);
    expect(ruleMatches(rule({ operator: "equals", value: "rewe" }), subject)).toBe(false);
    expect(ruleMatches(rule({ operator: "starts_with", value: "rewe m" }), subject)).toBe(true);
    expect(ruleMatches(rule({ operator: "starts_with", value: "markt" }), subject)).toBe(false);
  });

  it("looks at the memo when asked", () => {
    expect(ruleMatches(rule({ field: "memo", value: "danke" }), subject)).toBe(true);
    expect(ruleMatches(rule({ field: "memo", value: "rewe" }), subject)).toBe(false);
    expect(ruleMatches(rule({ field: "memo" }), { ...subject, memo: null })).toBe(false);
  });

  it("restricts to an exact amount when set", () => {
    expect(ruleMatches(rule({ amount: -1234 }), subject)).toBe(true);
    expect(ruleMatches(rule({ amount: 1234 }), subject)).toBe(false);
  });

  it("never matches an empty value", () => {
    expect(ruleMatches(rule({ value: "  " }), subject)).toBe(false);
  });
});

describe("applyRules", () => {
  it("takes each action from the first matching rule that has it", () => {
    const outcome = applyRules(
      [
        rule({ id: "miss", value: "lidl", setPayeeId: "lidl", setCategoryId: "x" }),
        rule({ id: "rename", setPayeeId: "rewe" }),
        rule({ id: "rename2", setPayeeId: "other" }),
        rule({ id: "cat", field: "memo", value: "danke", setCategoryId: "groceries" }),
      ],
      subject,
    );
    expect(outcome).toEqual({
      payeeId: "rewe",
      categoryId: "groceries",
      appliedRuleIds: ["rename", "cat"],
    });
  });

  it("returns nulls when nothing matches", () => {
    expect(applyRules([rule({ value: "lidl", setPayeeId: "p" })], subject)).toEqual({
      payeeId: null,
      categoryId: null,
      appliedRuleIds: [],
    });
  });
});
