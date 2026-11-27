import { describe, expect, it } from "vitest";
import {
  applyRules,
  normalizeRuleText,
  outcomeOfRule,
  type Rule,
  type RuleSuggestionInput,
  ruleMatches,
  suggestRule,
} from "./rules.ts";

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
      transferAccountId: null,
      categoryId: "groceries",
      appliedRuleIds: ["rename", "cat"],
    });
  });

  it("returns nulls when nothing matches", () => {
    expect(applyRules([rule({ value: "lidl", setPayeeId: "p" })], subject)).toEqual({
      payeeId: null,
      transferAccountId: null,
      categoryId: null,
      appliedRuleIds: [],
    });
  });

  it("lets a transfer action take the payee's place", () => {
    const rules = [
      rule({ id: "transfer", setTransferAccountId: "savings" }),
      rule({ id: "rename", setPayeeId: "rewe", setCategoryId: "groceries" }),
    ];
    expect(applyRules(rules, subject)).toEqual({
      payeeId: null,
      transferAccountId: "savings",
      categoryId: "groceries",
      appliedRuleIds: ["transfer", "rename"],
    });
    expect(applyRules([...rules].reverse(), subject).payeeId).toBe("rewe");
  });
});

describe("outcomeOfRule", () => {
  const rules = [
    rule({ id: "early", setCategoryId: "early-cat" }),
    rule({ id: "late", setPayeeId: "rewe", setCategoryId: "late-cat" }),
    rule({ id: "miss", value: "lidl", setPayeeId: "lidl" }),
  ];
  it("keeps only the actions that rule supplies", () => {
    expect(outcomeOfRule(rules, subject, "late")).toEqual({
      payeeId: "rewe",
      transferAccountId: null,
      categoryId: null,
    });
    expect(outcomeOfRule(rules, subject, "early")).toEqual({
      payeeId: null,
      transferAccountId: null,
      categoryId: "early-cat",
    });
  });
  it("is empty for rules that do not match or do not exist", () => {
    const none = { payeeId: null, transferAccountId: null, categoryId: null };
    expect(outcomeOfRule(rules, subject, "miss")).toEqual(none);
    expect(outcomeOfRule(rules, subject, "nope")).toEqual(none);
  });
});

describe("suggestRule", () => {
  const base: RuleSuggestionInput = {
    imported: true,
    bankPayee: null,
    creditorId: null,
    purpose: null,
    remittance: null,
    payeeName: null,
    memo: null,
    categoryId: null,
  };
  it("uses the bank's payee and keeps a renamed payee and the category as actions", () => {
    expect(
      suggestRule({ ...base, bankPayee: "REWE SAGT  DANKE", payeeName: "REWE", categoryId: "c" }),
    ).toEqual({
      field: "payee",
      operator: "equals",
      value: "REWE SAGT DANKE",
      setPayeeName: "REWE",
      setCategoryId: "c",
    });
  });
  it("sets no payee that the condition already names", () => {
    expect(suggestRule({ ...base, bankPayee: "Rewe", payeeName: "REWE" }).setPayeeName).toBeNull();
  });
  it("falls back to the creditor ID, the purpose, then the whole text", () => {
    const memo = (extra: Partial<RuleSuggestionInput>) => suggestRule({ ...base, ...extra });
    expect(memo({ creditorId: "DE98ZZZ09999999999", purpose: "Beitrag" })).toMatchObject({
      field: "memo",
      operator: "contains",
      value: "DE98ZZZ09999999999",
    });
    expect(memo({ purpose: "Beitrag", remittance: "SVWZ+ Beitrag" }).value).toBe("Beitrag");
    expect(memo({ remittance: "SVWZ+ Beitrag" }).value).toBe("SVWZ+ Beitrag");
    expect(memo({}).value).toBe("");
  });
  it("uses payee name or memo of a transaction entered by hand", () => {
    expect(suggestRule({ ...base, imported: false, payeeName: "Bäcker", memo: "x" })).toMatchObject(
      { field: "payee", operator: "equals", value: "Bäcker", setPayeeName: null },
    );
    expect(suggestRule({ ...base, imported: false, memo: "Miete März" })).toMatchObject({
      field: "memo",
      value: "Miete März",
    });
  });
  it("clips the value to the rule limit", () => {
    expect(suggestRule({ ...base, bankPayee: "x".repeat(300) }).value).toHaveLength(200);
  });
});
