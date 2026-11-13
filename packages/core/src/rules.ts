/**
 * Payee and category rules for imported transactions (docs/domain/data-model.md#rules).
 *
 * A rule has one condition — the bank's payee name or the remittance text (memo) `contains`,
 * `equals` or `starts_with` a value, optionally only for an exact amount — and up to two
 * actions: set the payee, set the category. Rules are checked in order; for each action the
 * first matching rule that has it wins, so a broad "rename" rule and a more specific
 * "categorize" rule can both apply to one transaction.
 */

export type RuleField = "payee" | "memo";
export type RuleOperator = "contains" | "equals" | "starts_with";

export interface Rule<Id = string> {
  id: Id;
  field: RuleField;
  operator: RuleOperator;
  value: string;
  /** Signed minor units; null matches any amount. */
  amount: number | null;
  setPayeeId: Id | null;
  setCategoryId: Id | null;
}

/** What rules look at: the transaction as the bank sent it. */
export interface RuleSubject {
  payee: string | null;
  memo: string | null;
  amount: number;
}

export interface RuleOutcome<Id = string> {
  payeeId: Id | null;
  categoryId: Id | null;
  /** Ids of the rules whose actions were used, in order. */
  appliedRuleIds: Id[];
}

/** Lower case, whitespace collapsed and trimmed — bank texts are full of odd spacing. */
export function normalizeRuleText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function ruleMatches(rule: Rule<unknown>, subject: RuleSubject): boolean {
  if (rule.amount !== null && rule.amount !== subject.amount) return false;
  const needle = normalizeRuleText(rule.value);
  if (needle === "") return false;
  const raw = rule.field === "payee" ? subject.payee : subject.memo;
  if (raw === null) return false;
  const haystack = normalizeRuleText(raw);
  switch (rule.operator) {
    case "contains":
      return haystack.includes(needle);
    case "equals":
      return haystack === needle;
    case "starts_with":
      return haystack.startsWith(needle);
  }
}

/** Applies ordered rules to one transaction. Rules without any action are ignored. */
export function applyRules<Id>(rules: readonly Rule<Id>[], subject: RuleSubject): RuleOutcome<Id> {
  const outcome: RuleOutcome<Id> = { payeeId: null, categoryId: null, appliedRuleIds: [] };
  for (const rule of rules) {
    const setsPayee = outcome.payeeId === null && rule.setPayeeId !== null;
    const setsCategory = outcome.categoryId === null && rule.setCategoryId !== null;
    if (!(setsPayee || setsCategory) || !ruleMatches(rule, subject)) continue;
    if (setsPayee) outcome.payeeId = rule.setPayeeId;
    if (setsCategory) outcome.categoryId = rule.setCategoryId;
    outcome.appliedRuleIds.push(rule.id);
    if (outcome.payeeId !== null && outcome.categoryId !== null) break;
  }
  return outcome;
}
