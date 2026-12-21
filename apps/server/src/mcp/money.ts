/**
 * Adds readable amounts to API results for an assistant: every integer minor-unit field keeps its
 * value and gets a `<name>Formatted` sibling (`"1.234,56 €"`), so a model neither has to divide by
 * 100 nor guess the currency. Money fields are recognised by name, because the API's JSON carries
 * no types; a number under any other name (`shareBp`, counts) is left alone.
 */
import { formatMoney } from "@budget-budget/core";

const MONEY_KEYS = new Set([
  "amount",
  "balance",
  "clearedBalance",
  "pendingBalance",
  "bankBalance",
  "lastReconciledBalance",
  "assigned",
  "activity",
  "available",
  "averageSpending",
  "income",
  "expense",
  "net",
  "assets",
  "debts",
  "overspent",
  "readyToAssign",
  "total",
  "average",
  "onBudget",
  "tracking",
]);
/** Arrays of money (one value per month). */
const MONEY_LIST_KEYS = new Set(["perMonth"]);

export function withFormattedMoney(value: unknown, currency: string, locale?: string): unknown {
  const format = (amount: number) => formatMoney(amount, currency, locale);
  const walk = (node: unknown, own: string): unknown => {
    if (Array.isArray(node)) return node.map((item) => walk(item, own));
    if (node === null || typeof node !== "object") return node;
    const source = node as Record<string, unknown>;
    // Accounts carry their own currency; it wins over the budget's.
    const cur = typeof source.currency === "string" ? source.currency : own;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(source)) {
      out[key] = walk(child, cur);
      if (MONEY_KEYS.has(key) && typeof child === "number" && Number.isInteger(child)) {
        out[`${key}Formatted`] = cur === currency ? format(child) : formatMoney(child, cur, locale);
      } else if (MONEY_LIST_KEYS.has(key) && Array.isArray(child)) {
        out[`${key}Formatted`] = child.map((n) =>
          typeof n === "number" && Number.isInteger(n) ? formatMoney(n, cur, locale) : n,
        );
      }
    }
    return out;
  };
  return walk(value, currency);
}
