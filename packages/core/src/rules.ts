/**
 * Payee and category rules for imported transactions (docs/domain/data-model.md#rules).
 *
 * A rule has one condition — the bank's payee name or the remittance text (memo) `contains`,
 * `equals` or `starts_with` a value, optionally only for an exact amount — and up to two
 * actions: set the payee (or make it a transfer to an own account), set the category. Rules are
 * checked in order; for each action the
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
  /** Makes the transaction a transfer to this account; takes the payee's place, so never set together with `setPayeeId`. */
  setTransferAccountId?: Id | null;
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
  /** Set instead of `payeeId` when the winning payee action is a transfer. */
  transferAccountId: Id | null;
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

const hasPayeeAction = (rule: Rule<unknown>) =>
  rule.setPayeeId !== null || (rule.setTransferAccountId ?? null) !== null;

/** Applies ordered rules to one transaction. Rules without any action are ignored. */
export function applyRules<Id>(rules: readonly Rule<Id>[], subject: RuleSubject): RuleOutcome<Id> {
  const outcome: RuleOutcome<Id> = {
    payeeId: null,
    transferAccountId: null,
    categoryId: null,
    appliedRuleIds: [],
  };
  for (const rule of rules) {
    const payeeDecided = outcome.payeeId !== null || outcome.transferAccountId !== null;
    const setsPayee = !payeeDecided && hasPayeeAction(rule);
    const setsCategory = outcome.categoryId === null && rule.setCategoryId !== null;
    if (!(setsPayee || setsCategory) || !ruleMatches(rule, subject)) continue;
    if (setsPayee) {
      outcome.payeeId = rule.setPayeeId;
      outcome.transferAccountId = rule.setTransferAccountId ?? null;
    }
    if (setsCategory) outcome.categoryId = rule.setCategoryId;
    outcome.appliedRuleIds.push(rule.id);
    if (
      (outcome.payeeId !== null || outcome.transferAccountId !== null) &&
      outcome.categoryId !== null
    )
      break;
  }
  return outcome;
}

/**
 * The part of `applyRules(rules, subject)` that comes from one rule: the payee and/or category
 * that rule supplied, or null where an earlier rule won (or the rule doesn't match or doesn't
 * have that action). Used to apply a single rule to existing transactions without letting it
 * override what an earlier rule decides.
 */
export function outcomeOfRule<Id>(
  rules: readonly Rule<Id>[],
  subject: RuleSubject,
  ruleId: Id,
): { payeeId: Id | null; transferAccountId: Id | null; categoryId: Id | null } {
  const outcome = applyRules(rules, subject);
  const rule = outcome.appliedRuleIds.includes(ruleId) ? rules.find((r) => r.id === ruleId) : null;
  if (!rule) return { payeeId: null, transferAccountId: null, categoryId: null };
  // A rule's action counts when it is the first matching rule with that action: it is then the
  // value the outcome took.
  const first = (has: (r: Rule<Id>) => boolean) =>
    rules.find((r) => has(r) && ruleMatches(r, subject));
  const payeeWins = first(hasPayeeAction) === rule;
  return {
    payeeId: payeeWins ? rule.setPayeeId : null,
    transferAccountId: payeeWins ? (rule.setTransferAccountId ?? null) : null,
    categoryId: first((r) => r.setCategoryId !== null) === rule ? rule.setCategoryId : null,
  };
}

/** What is known about a transaction when the user asks for a rule that would match it. */
export interface RuleSuggestionInput {
  imported: boolean;
  /** The payee as the bank sent it (imported only). */
  bankPayee: string | null;
  /** The creditor ID parsed from the remittance text, if any (imported only). */
  creditorId: string | null;
  /** The readable purpose parsed from the remittance text (imported only). */
  purpose: string | null;
  /** The full remittance text (imported only). */
  remittance: string | null;
  /** The transaction as it is now. */
  payeeName: string | null;
  memo: string | null;
  categoryId: string | null;
}

export interface RuleSuggestion {
  field: RuleField;
  operator: RuleOperator;
  /** Empty when nothing usable is known; the user has to type one. */
  value: string;
  setPayeeName: string | null;
  setCategoryId: string | null;
}

const MAX_RULE_VALUE = 200;
const clip = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, MAX_RULE_VALUE).trim();

/**
 * A rule that matches the given transaction: the bank's payee name when there is one, otherwise
 * a distinctive part of the remittance text (creditor ID, else the readable purpose, else the
 * whole text). Actions repeat what the transaction has now: its payee (when that is not what the
 * condition already says) and its category. For a transaction entered by hand the payee name and
 * memo stand in for what the bank would send.
 */
export function suggestRule(input: RuleSuggestionInput): RuleSuggestion {
  const payeeName = input.payeeName ? clip(input.payeeName) : "";
  let field: RuleField = "memo";
  let operator: RuleOperator = "contains";
  let value: string;
  let conditionPayee: string | null = null;
  if (input.imported) {
    const bankPayee = input.bankPayee ? clip(input.bankPayee) : "";
    if (bankPayee !== "") {
      field = "payee";
      operator = "equals";
      value = bankPayee;
      conditionPayee = bankPayee;
    } else {
      value = clip(input.creditorId ?? input.purpose ?? input.remittance ?? "");
    }
  } else if (payeeName !== "") {
    field = "payee";
    operator = "equals";
    value = payeeName;
    conditionPayee = payeeName;
  } else {
    value = clip(input.memo ?? "");
  }
  const sameAsCondition =
    conditionPayee !== null && normalizeRuleText(conditionPayee) === normalizeRuleText(payeeName);
  return {
    field,
    operator,
    value,
    setPayeeName: payeeName !== "" && !sameAsCondition ? payeeName : null,
    setCategoryId: input.categoryId,
  };
}
