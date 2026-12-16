/**
 * The parts of the YNAB API (https://api.ynab.com, OpenAPI spec `papi/open_api_spec.yaml`) that
 * the import reads. Amounts are milliunits (1000 = one currency unit), dates are `YYYY-MM-DD`.
 *
 * These are zod schemas so a response that doesn't look as expected fails with a clear message
 * instead of producing wrong data; unknown fields are dropped (the full export is large). Enum-like
 * fields stay plain strings: the mapping decides what to do with a value it doesn't know.
 */
import { z } from "zod";

const milli = z.number().int();
const optionalString = z.string().nullish();

export const ynabCurrencyFormat = z
  .object({ iso_code: z.string(), decimal_digits: z.number().int().optional() })
  .nullish();

/** One entry of `GET /plans` (formerly `/workspaces`). */
export const ynabBudgetSummary = z.object({
  id: z.string(),
  name: z.string(),
  last_modified_on: optionalString,
  first_month: optionalString,
  last_month: optionalString,
  currency_format: ynabCurrencyFormat,
});
export type YnabBudgetSummary = z.infer<typeof ynabBudgetSummary>;

export const ynabAccount = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  on_budget: z.boolean(),
  closed: z.boolean(),
  deleted: z.boolean(),
  /** Current balance (cleared + uncleared). */
  balance: milli,
});
export type YnabAccount = z.infer<typeof ynabAccount>;

export const ynabPayee = z.object({
  id: z.string(),
  name: z.string(),
  /** Set on the special payee that represents a transfer to that account. */
  transfer_account_id: optionalString,
  deleted: z.boolean(),
});
export type YnabPayee = z.infer<typeof ynabPayee>;

export const ynabCategoryGroup = z.object({
  id: z.string(),
  name: z.string(),
  hidden: z.boolean(),
  /** YNAB's own group holding "Inflow: Ready to Assign". */
  internal: z.boolean().nullish(),
  deleted: z.boolean(),
});
export type YnabCategoryGroup = z.infer<typeof ynabCategoryGroup>;

export const ynabCategory = z.object({
  id: z.string(),
  category_group_id: z.string(),
  name: z.string(),
  hidden: z.boolean(),
  internal: z.boolean().nullish(),
  deleted: z.boolean(),
  /** Assigned in the month this category object belongs to. */
  budgeted: milli,
  /** Available at the end of that month. */
  balance: milli,
  goal_type: optionalString,
  goal_needs_whole_amount: z.boolean().nullish(),
  goal_day: z.number().int().nullish(),
  goal_cadence: z.number().int().nullish(),
  goal_cadence_frequency: z.number().int().nullish(),
  goal_target: milli.nullish(),
  goal_target_date: optionalString,
  /** Deprecated in favor of `goal_target_date`. */
  goal_target_month: optionalString,
});
export type YnabCategory = z.infer<typeof ynabCategory>;

export const ynabMonth = z.object({
  /** First day of the month. */
  month: z.string(),
  deleted: z.boolean(),
  to_be_budgeted: milli.nullish(),
  categories: z.array(ynabCategory),
});
export type YnabMonth = z.infer<typeof ynabMonth>;

export const ynabTransaction = z.object({
  id: z.string(),
  date: z.string(),
  amount: milli,
  memo: optionalString,
  cleared: z.string(),
  approved: z.boolean(),
  account_id: z.string(),
  payee_id: optionalString,
  category_id: optionalString,
  transfer_account_id: optionalString,
  transfer_transaction_id: optionalString,
  deleted: z.boolean(),
});
export type YnabTransaction = z.infer<typeof ynabTransaction>;

export const ynabSubtransaction = z.object({
  id: z.string(),
  transaction_id: z.string(),
  amount: milli,
  memo: optionalString,
  payee_id: optionalString,
  category_id: optionalString,
  transfer_account_id: optionalString,
  transfer_transaction_id: optionalString,
  deleted: z.boolean(),
});
export type YnabSubtransaction = z.infer<typeof ynabSubtransaction>;

export const ynabScheduledSubtransaction = z.object({
  id: z.string(),
  scheduled_transaction_id: z.string(),
  amount: milli,
  deleted: z.boolean(),
});
export type YnabScheduledSubtransaction = z.infer<typeof ynabScheduledSubtransaction>;

export const ynabScheduledTransaction = z.object({
  id: z.string(),
  date_first: z.string(),
  date_next: z.string(),
  frequency: z.string(),
  amount: milli,
  memo: optionalString,
  account_id: z.string(),
  payee_id: optionalString,
  category_id: optionalString,
  transfer_account_id: optionalString,
  deleted: z.boolean(),
  /** Present in the full export; the top-level `scheduled_subtransactions` list has them too. */
  subtransactions: z.array(ynabScheduledSubtransaction).nullish(),
});
export type YnabScheduledTransaction = z.infer<typeof ynabScheduledTransaction>;

/** `GET /plans/{id}`: effectively a full export of the budget. */
export const ynabBudget = z.object({
  id: z.string(),
  name: z.string(),
  currency_format: ynabCurrencyFormat,
  accounts: z.array(ynabAccount),
  payees: z.array(ynabPayee),
  category_groups: z.array(ynabCategoryGroup),
  categories: z.array(ynabCategory),
  months: z.array(ynabMonth),
  transactions: z.array(ynabTransaction),
  subtransactions: z.array(ynabSubtransaction).default([]),
  scheduled_transactions: z.array(ynabScheduledTransaction).default([]),
  scheduled_subtransactions: z.array(ynabScheduledSubtransaction).default([]),
});
export type YnabBudget = z.infer<typeof ynabBudget>;
