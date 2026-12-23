/**
 * Database schema. Conventions (see docs/domain/data-model.md):
 * - Amounts are bigint minor units (cents), mapped to JS numbers.
 * - Budget months are stored as the first day of the month (`date`).
 * - Everything a user can see belongs to exactly one workspace (ADR 0027, docs/platform.md).
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid().primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());
const money = () => bigint({ mode: "number" });

// --- Users & sharing ---------------------------------------------------------

/** `owner` administers the whole installation (system page, updates); there is exactly one. */
export const instanceRole = pgEnum("instance_role", ["owner", "member"]);

/**
 * Matches better-auth's core `user` model (ADR 0007) plus `instanceRole`. The first
 * account created on a fresh installation becomes the instance owner; the partial
 * unique index makes "exactly one owner" race-safe at the database level.
 */
export const users = pgTable(
  "users",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    instanceRole: instanceRole().notNull().default("member"),
    /** better-auth's two-factor plugin (ADR 0021): true once a TOTP secret was verified. */
    twoFactorEnabled: boolean().notNull().default(false),
    /**
     * Set when the instance owner disabled the account (ADR 0024): no sign-in, no valid session.
     * Reversible; the data stays. `null` = active.
     */
    disabledAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_one_instance_owner")
      .on(t.instanceRole)
      .where(sql`${t.instanceRole} = 'owner'`),
  ],
);

// better-auth's session, account (login methods, incl. the password hash) and verification tables.
export const sessions = pgTable(
  "sessions",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ipAddress: text(),
    userAgent: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

/** Login methods of a user (better-auth calls this "account"; ours are money accounts). */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The user's id at the provider; for email + password this is the user id itself. */
    accountId: text().notNull(),
    /** `credential` for email + password, later the OIDC provider's id. */
    providerId: text().notNull(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    /** scrypt hash, never the password. */
    password: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.identifier)],
);

/**
 * TOTP secret and backup codes of a user (better-auth `twoFactor` plugin, ADR 0021). Both are
 * stored encrypted with `APP_SECRET`. A row with `verified = false` is a setup in progress; sign-in
 * only asks for the second factor once the user's `two_factor_enabled` is true.
 */
export const twoFactors = pgTable(
  "two_factors",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secret: text().notNull(),
    backupCodes: text().notNull(),
    verified: boolean().notNull().default(true),
    failedVerificationCount: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.userId)],
);

// Session id identifies the issuing login for remote revocation. Recognition survives logout.
export const knownDevices = pgTable(
  "known_devices",
  {
    tokenHash: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    failures: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

/**
 * Wrong-password counter per account (ADR 0023), keyed by the lower-cased sign-in email — also
 * for emails without an account, so unknown and known emails behave the same. Not a foreign key
 * for that reason. Rows are removed on a successful sign-in.
 */
export const signInAttempts = pgTable("sign_in_attempts", {
  email: text().primaryKey(),
  failures: integer().notNull().default(0),
  lockedUntil: timestamp({ withTimezone: true }),
  updatedAt: updatedAt(),
});

export const healthcheckAllowlistKind = pgEnum("healthcheck_allowlist_kind", ["host", "network"]);

/**
 * Instance-wide allowlist for Healthchecks ping URLs that point into the local network
 * (self-hosted Healthchecks); maintained by the instance owner only. `host`: a host name,
 * `network`: an IP address or CIDR range, both normalized. See docs/integrations/healthchecks.md.
 */
export const healthcheckAllowlist = pgTable("healthcheck_allowlist", {
  id: id(),
  kind: healthcheckAllowlistKind().notNull(),
  value: text().notNull().unique(),
  createdAt: createdAt(),
});

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberRole = pgEnum("member_role", ["owner", "editor", "viewer"]);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole().notNull().default("editor"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** One-time link that lets a person join a workspace (and sign up, once the instance is closed). */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    role: memberRole().notNull(),
    /** If set, only this address (case-insensitive) can accept. */
    email: text(),
    /** SHA-256 of the token in the link; the token itself is never stored. */
    tokenHash: text().notNull().unique(),
    createdBy: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
    acceptedBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId)],
);

/** What a personal API token may do (ADR 0027): `read` only GET/HEAD, `write` everything the user may. */
export const apiTokenScope = pgEnum("api_token_scope", ["read", "write"]);

/**
 * Personal API token (ADR 0027): `Authorization: Bearer bb_…` for scripts and MCP clients. Only
 * the SHA-256 of the token is stored; `prefix` (the first characters) is shown to recognise it.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    tokenHash: text().notNull().unique(),
    prefix: text().notNull(),
    scope: apiTokenScope().notNull().default("read"),
    expiresAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId)],
);

/** The workspaces a token may reach (never more than the user's memberships, checked per request). */
export const apiTokenWorkspaces = pgTable(
  "api_token_workspaces",
  {
    tokenId: uuid()
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.tokenId, t.workspaceId] })],
);

// --- Domain ------------------------------------------------------------------

export const budgetingMethod = pgEnum("budgeting_method", ["zero_based_envelope"]);

/** The budget side of a workspace: its main currency and budgeting method. One row per workspace. */
export const budgetSettings = pgTable(
  "budget_settings",
  {
    workspaceId: uuid()
      .primaryKey()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** ISO 4217 code of the budget's main currency. */
    currency: text().notNull(),
    method: budgetingMethod().notNull().default("zero_based_envelope"),
    /** Expected inflation per year in millionths of a percent, 2 % unless changed. */
    expectedInflation: bigint({ mode: "number" }).notNull().default(2000000),
    /** The region whose price index past values are compared with (IMF code), or none. */
    inflationRegion: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("budget_settings_inflation_range", sql`${t.expectedInflation} between 0 and 100000000`),
  ],
);

// --- Price indexes -----------------------------------------------------------
// Public IMF data, kept once per installation and belonging to no workspace (ADR 0102).

/** The latest month of every country's series, per frequency ("M" or "Q"). */
export const priceOverview = pgTable(
  "price_overview",
  {
    code: text().notNull(),
    frequency: text().$type<"M" | "Q">().notNull(),
    latestMonth: date().notNull(),
  },
  (t) => [primaryKey({ columns: [t.code, t.frequency] })],
);

/** The state of a region's stored series. */
export const priceSeries = pgTable("price_series", {
  code: text().primaryKey(),
  frequency: text().$type<"M" | "Q">(),
  fetchedAt: timestamp({ withTimezone: true }),
  /** Set while the last attempt failed. */
  failedAt: timestamp({ withTimezone: true }),
});

export const priceIndex = pgTable(
  "price_index",
  {
    code: text()
      .notNull()
      .references(() => priceSeries.code, { onDelete: "cascade" }),
    /** First day of the month the value stands for. */
    month: date().notNull(),
    value: doublePrecision().notNull(),
  },
  (t) => [primaryKey({ columns: [t.code, t.month] })],
);

// --- Accounts ----------------------------------------------------------------

export const accountType = pgEnum("account_type", [
  "checking",
  "savings",
  "credit_card",
  "cash",
  "loan",
  "investment",
  "other",
]);

export const accounts = pgTable(
  "accounts",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    type: accountType().notNull(),
    /** On-budget accounts feed "ready to assign"; tracking accounts only count towards net worth. */
    onBudget: boolean().notNull().default(true),
    currency: text().notNull(),
    sortOrder: integer().notNull().default(0),
    closedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.workspaceId)],
);

/**
 * One row per reconciliation of an account (docs/domain/data-model.md#accounts): the moment the
 * user confirmed the cleared balance, and that balance. The latest row is "last reconciled".
 */
export const reconciliations = pgTable(
  "reconciliations",
  {
    id: id(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    reconciledAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    balance: money().notNull(),
    /** How many transactions went from cleared to reconciled. */
    reconciledCount: integer().notNull(),
  },
  (t) => [index().on(t.accountId, t.reconciledAt)],
);

export const loanRatePeriod = pgEnum("loan_rate_period", ["year", "month"]);
export const loanBookingFrequency = pgEnum("loan_booking_frequency", [
  "monthly",
  "quarterly",
  "yearly",
]);
export const loanPaymentMode = pgEnum("loan_payment_mode", ["schedules", "annuity", "principal"]);

/**
 * Terms of a loan account (ADR 0029), 1:1 to the account; only accounts of type `loan` use them,
 * but the row stays when the type changes. One current rate, no history.
 */
export const loanTerms = pgTable(
  "loan_terms",
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** Nominal interest rate in millionths of a percent (3.45 % = 3450000), per `ratePeriod`. */
    interestRate: bigint({ mode: "number" }).notNull(),
    ratePeriod: loanRatePeriod().notNull().default("year"),
    bookingFrequency: loanBookingFrequency().notNull().default("monthly"),
    /** 1-31, clamped to the length of the month. */
    bookingDay: integer().notNull().default(1),
    /** Book the interest as transactions; off for bank-linked accounts (the bank brings it). */
    autoBooking: boolean().notNull(),
    paymentMode: loanPaymentMode().notNull(),
    /** Annuity: the monthly payment; principal: the monthly principal. Minor units, > 0. */
    paymentAmount: money(),
    /** Day of the month of the payment in the modes without schedules. */
    paymentDay: integer().notNull().default(1),
    /**
     * Interest counts from here, if nothing was booked yet: the day the rate was stored, moved
     * forward when automatic booking is switched on or the account becomes a loan / is reopened,
     * so that no interest is booked retroactively.
     */
    accrualStart: date().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("loan_terms_rate_range", sql`${t.interestRate} between 0 and 100000000`),
    check("loan_terms_booking_day", sql`${t.bookingDay} between 1 and 31`),
    check("loan_terms_payment_day", sql`${t.paymentDay} between 1 and 31`),
    check(
      "loan_terms_payment_amount",
      sql`(${t.paymentMode} = 'schedules' and ${t.paymentAmount} is null) or (${t.paymentMode} <> 'schedules' and ${t.paymentAmount} > 0)`,
    ),
  ],
);

export const investmentBookingFrequency = pgEnum("investment_booking_frequency", [
  "monthly",
  "quarterly",
  "yearly",
]);
export const investmentSavingsMode = pgEnum("investment_savings_mode", ["schedules", "fixed"]);
export const investmentTargetKind = pgEnum("investment_target_kind", ["default", "amount", "date"]);

/**
 * Terms of an investment or savings account (ADR 0031), 1:1 to the account; only accounts of
 * type `investment` or `savings` use them, but the row stays when the type changes.
 */
export const investmentTerms = pgTable(
  "investment_terms",
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** Expected effective return per year in millionths of a percent (5 % = 5000000), optional. */
    expectedReturn: bigint({ mode: "number" }),
    /** Expected yearly volatility in millionths of a percent (ADR 0103), optional. */
    expectedVolatility: bigint({ mode: "number" }),
    bookingFrequency: investmentBookingFrequency().notNull().default("monthly"),
    /** 1-31, clamped to the length of the month. */
    bookingDay: integer().notNull().default(1),
    /** Book the expected return as transactions; off for bank-linked accounts by default. */
    autoBooking: boolean().notNull(),
    savingsMode: investmentSavingsMode().notNull(),
    /** Mode `fixed`: the monthly savings, minor units, 0 allowed. */
    savingsAmount: money(),
    savingsDay: integer().notNull().default(1),
    /** Yearly increase of the savings in millionths of a percent (3 % = 3000000), 0 = none. */
    savingsGrowth: bigint({ mode: "number" }).notNull().default(0),
    /** 1-12: from this month's savings date on the raised amount is saved. */
    savingsGrowthMonth: integer().notNull().default(1),
    targetKind: investmentTargetKind().notNull().default("default"),
    targetAmount: money(),
    targetDate: date(),
    /**
     * Set for a target amount in purchasing power: the day whose purchasing power it means
     * (the day it was saved). Null: a nominal amount.
     */
    targetPriceBasis: date(),
    /**
     * The return counts from here, if nothing was booked yet: the day the expected return was
     * stored, moved forward when booking is switched on or the account becomes an investment
     * account again / is reopened, so that no return is booked retroactively.
     */
    accrualStart: date().notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      "investment_terms_return_range",
      sql`${t.expectedReturn} is null or ${t.expectedReturn} between 0 and 100000000`,
    ),
    check("investment_terms_booking_day", sql`${t.bookingDay} between 1 and 31`),
    check("investment_terms_savings_day", sql`${t.savingsDay} between 1 and 31`),
    check(
      "investment_terms_savings_growth",
      sql`${t.savingsGrowth} between 0 and 100000000 and ${t.savingsGrowthMonth} between 1 and 12`,
    ),
    check(
      "investment_terms_savings_amount",
      sql`(${t.savingsMode} = 'schedules' and ${t.savingsAmount} is null) or (${t.savingsMode} = 'fixed' and ${t.savingsAmount} >= 0)`,
    ),
    check(
      "investment_terms_volatility_range",
      sql`${t.expectedVolatility} is null or ${t.expectedVolatility} between 0 and 100000000`,
    ),
    check(
      "investment_terms_price_basis",
      sql`${t.targetPriceBasis} is null or ${t.targetKind} = 'amount'`,
    ),
    check(
      "investment_terms_target",
      sql`(${t.targetKind} = 'default' and ${t.targetAmount} is null and ${t.targetDate} is null) or (${t.targetKind} = 'amount' and ${t.targetAmount} > 0 and ${t.targetDate} is null) or (${t.targetKind} = 'date' and ${t.targetAmount} is null and ${t.targetDate} is not null)`,
    ),
  ],
);

export const withdrawalMode = pgEnum("withdrawal_mode", ["amount", "duration"]);
export const withdrawalTaxKind = pgEnum("withdrawal_tax_kind", [
  "equity",
  "mixed",
  "fund",
  "interest",
]);

/** The saved inputs of an account's withdrawal plan (ADR 0104), 1:1 to the account. */
export const withdrawalPlans = pgTable(
  "withdrawal_plans",
  {
    accountId: uuid()
      .primaryKey()
      .references(() => accounts.id, { onDelete: "cascade" }),
    mode: withdrawalMode().notNull(),
    /** Mode `amount`: what should arrive per month after tax, minor units. */
    amount: money(),
    /** Mode `duration`: how long the money should last. */
    years: integer(),
    /** The first withdrawal. Null or passed: next month. */
    startDate: date(),
    /** Return during the withdrawals, millionths of a percent. Null: the account's used return. */
    returnRate: bigint({ mode: "number" }),
    /** The amount is in today's money and grows with the expected inflation. */
    indexed: boolean().notNull(),
    taxKind: withdrawalTaxKind().notNull(),
    /** Percent of the income tax: 0, 8 or 9. */
    churchTax: integer().notNull(),
    /** The free part of the saver's allowance per year, minor units. */
    allowance: money().notNull(),
    /** Basiszins of the Vorabpauschale, millionths of a percent, 0 = none. */
    baseRate: bigint({ mode: "number" }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("withdrawal_plans_church_tax", sql`${t.churchTax} in (0, 8, 9)`),
    check(
      "withdrawal_plans_values",
      sql`${t.allowance} >= 0 and ${t.baseRate} between 0 and 100000000 and (${t.returnRate} is null or ${t.returnRate} between 0 and 100000000)`,
    ),
    check(
      "withdrawal_plans_mode",
      sql`(${t.mode} = 'amount' and ${t.amount} > 0 and ${t.years} is null) or (${t.mode} = 'duration' and ${t.years} between 1 and 60 and ${t.amount} is null)`,
    ),
  ],
);

// --- Categories & monthly assignments ---------------------------------------

export const categoryGroups = pgTable("category_groups", {
  id: id(),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  name: text().notNull(),
  sortOrder: integer().notNull().default(0),
  hidden: boolean().notNull().default(false),
});

/**
 * `income` is the built-in "Ready to Assign" category: transactions in it are
 * income. Exactly one per budget, outside any group, never assigned to.
 */
export const categoryKind = pgEnum("category_kind", ["regular", "income"]);

export const categories = pgTable(
  "categories",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: categoryKind().notNull().default("regular"),
    /** Null only for the income category. */
    groupId: uuid().references(() => categoryGroups.id, { onDelete: "restrict" }),
    name: text().notNull(),
    /** A single emoji shown in front of the name (docs/domain/budgeting.md#category-icons). */
    icon: text(),
    sortOrder: integer().notNull().default(0),
    hidden: boolean().notNull().default(false),
    /**
     * Set on the payment category of a credit card account (ADR 0016); such a category is
     * otherwise a regular one. Disabling the card's payment category clears it or deletes the row.
     */
    paymentAccountId: uuid()
      .unique()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /**
     * Set on the debt category of a tracking account such as a loan (ADR 0020): every transaction
     * of an on-budget account in this category is a transfer to the account, and every transfer to
     * it carries the category. Deleting the account only drops the link.
     */
    debtAccountId: uuid()
      .unique()
      .references(() => accounts.id, { onDelete: "set null" }),
  },
  (t) => [
    check("categories_group_matches_kind", sql`(${t.kind} = 'income') = (${t.groupId} is null)`),
    check(
      "categories_payment_account_is_regular",
      sql`${t.paymentAccountId} is null or ${t.kind} = 'regular'`,
    ),
    check(
      "categories_debt_account_is_regular",
      sql`${t.debtAccountId} is null or (${t.kind} = 'regular' and ${t.paymentAccountId} is null)`,
    ),
    uniqueIndex("categories_one_income_per_budget")
      .on(t.workspaceId)
      .where(sql`${t.kind} = 'income'`),
  ],
);

/** How much was assigned to a category in a month (the "envelope" fill). */
export const categoryMonths = pgTable(
  "category_months",
  {
    categoryId: uuid()
      .notNull()
      .references(() => categories.id, { onDelete: "cascade" }),
    month: date().notNull(),
    assigned: money().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.categoryId, t.month] })],
);

export const targetType = pgEnum("target_type", [
  "balance",
  "balance_by_date",
  "set_aside",
  "refill",
]);
export const targetPeriodUnit = pgEnum("target_period_unit", ["weeks", "months", "years"]);

/**
 * The current target of a category (docs/domain/budgeting.md#targets, ADR 0015): at most one per
 * category, no history. Which columns are set depends on `type` (enforced by the check below).
 */
export const categoryTargets = pgTable(
  "category_targets",
  {
    categoryId: uuid()
      .primaryKey()
      .references(() => categories.id, { onDelete: "cascade" }),
    type: targetType().notNull(),
    /** Minor units, > 0: the balance to have, the amount to set aside, or the level to refill to. */
    amount: money().notNull(),
    /** `balance_by_date`: first day of the month by whose end the balance is wanted. */
    targetMonth: date(),
    /** `set_aside`: weeks, months or years; `refill`: weeks, months or years. */
    periodUnit: targetPeriodUnit(),
    periodCount: integer(),
    /** `set_aside`: next due date; `refill`: months/years: a date in the first month of a period; weeks: a refill date. */
    dueDate: date(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("category_targets_amount_positive", sql`${t.amount} > 0`),
    check(
      "category_targets_fields_match_type",
      sql`(
        (${t.type} = 'balance' and ${t.targetMonth} is null and ${t.periodUnit} is null and ${t.periodCount} is null and ${t.dueDate} is null)
        or (${t.type} = 'balance_by_date' and ${t.targetMonth} is not null and ${t.periodUnit} is null and ${t.periodCount} is null and ${t.dueDate} is null)
        or (${t.type} = 'set_aside' and ${t.targetMonth} is null and ${t.periodUnit} is not null and ${t.periodCount} >= 1 and ${t.dueDate} is not null)
        or (${t.type} = 'refill' and ${t.targetMonth} is null and ${t.periodUnit} in ('weeks', 'months', 'years') and ${t.periodCount} >= 1 and ${t.dueDate} is not null)
      )`,
    ),
  ],
);

// --- Transactions ------------------------------------------------------------

export const payees = pgTable(
  "payees",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Category of the payee's latest categorized transaction, suggested on the next entry. */
    lastCategoryId: uuid().references(() => categories.id, { onDelete: "set null" }),
  },
  // Names are unique per budget, ignoring case ("REWE" and "Rewe" are the same payee).
  (t) => [uniqueIndex("payees_budget_name_unique").on(t.workspaceId, sql`lower(${t.name})`)],
);

export const clearedState = pgEnum("cleared_state", ["uncleared", "cleared", "reconciled"]);

export const transactions = pgTable(
  "transactions",
  {
    id: id(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    date: date().notNull(),
    /** Signed: negative = outflow, positive = inflow. */
    amount: money().notNull(),
    payeeId: uuid().references(() => payees.id, { onDelete: "set null" }),
    /** Null = uncategorized, or a split (see docs/domain/data-model.md). */
    categoryId: uuid().references(() => categories.id, { onDelete: "set null" }),
    memo: text(),
    cleared: clearedState().notNull().default("uncleared"),
    /**
     * The other side of a transfer between two of the budget's accounts (ADR 0012). Both halves
     * point at each other; deleting a half in SQL alone unlinks the other (the API deletes both).
     */
    transferTransactionId: uuid().references((): AnyPgColumn => transactions.id, {
      onDelete: "set null",
    }),
    /** Stable id from the bank import, used to de-duplicate. */
    importId: text(),
    /** Raw data as received from the bank, kept for rules and debugging. */
    importData: jsonb(),
    /** Created with the account as its opening balance; such an account may still be deleted. */
    startingBalance: boolean().notNull().default(false),
    /**
     * False for imported (or import-matched) transactions until the user has confirmed them;
     * they count as "to review" meanwhile. Entered by hand = approved.
     */
    approved: boolean().notNull().default(true),
    /**
     * Entered from a scheduled transaction (ADR 0013). Such a transaction stays approved when the
     * bank import matches it. A flag, not a foreign key: it must survive the schedule's end.
     */
    fromSchedule: boolean().notNull().default(false),
    /**
     * Imported while the bank has only reserved it (`PDNG`), not booked yet. The next sync turns
     * it into a normal imported transaction once the bank books it, or deletes it when the bank
     * drops it. Counts towards balances and activity like any other transaction, but stays
     * uncleared.
     */
    pending: boolean().notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.accountId, t.date),
    index().on(t.categoryId),
    index().on(t.transferTransactionId),
    uniqueIndex().on(t.accountId, t.importId),
  ],
);

/**
 * The interest bookings of a loan account (ADR 0029): one row per booking date that has been
 * dealt with. `transaction_id` is the booked transaction; it becomes null when the user deletes
 * it, so the period stays "done" and is not booked again (also null where nothing was due).
 */
export const loanInterestBookings = pgTable(
  "loan_interest_bookings",
  {
    id: id(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    bookingDate: date().notNull(),
    transactionId: uuid().references(() => transactions.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.accountId, t.bookingDate), index().on(t.transactionId)],
);

/**
 * The return bookings of an investment or savings account (ADR 0031): one row per booking date
 * that has been dealt with, like `loan_interest_bookings`.
 */
export const investmentReturnBookings = pgTable(
  "investment_return_bookings",
  {
    id: id(),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    bookingDate: date().notNull(),
    transactionId: uuid().references(() => transactions.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex().on(t.accountId, t.bookingDate), index().on(t.transactionId)],
);

/**
 * The lines of a split transaction (ADR 0014): one payment, several categories. The lines'
 * amounts add up to the parent's amount (checked by the API), the parent's `category_id` is null.
 * Never on a transfer half or in a tracking account.
 */
export const transactionSplits = pgTable(
  "transaction_splits",
  {
    id: id(),
    transactionId: uuid()
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    /** Signed like the parent. */
    amount: money().notNull(),
    /** Null = uncategorized: the split waits for review. */
    categoryId: uuid().references(() => categories.id, { onDelete: "set null" }),
    memo: text(),
    /** Overrides the parent's payee for this line. */
    payeeId: uuid().references(() => payees.id, { onDelete: "set null" }),
    sortOrder: integer().notNull().default(0),
  },
  (t) => [index().on(t.transactionId, t.sortOrder), index().on(t.categoryId)],
);

/**
 * Tags of a budget: a free classification of transactions that has no effect on anything else
 * (docs/domain/data-model.md#tags).
 */
export const tags = pgTable(
  "tags",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** Always `#rrggbb`, lower case. */
    color: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    // Names are unique per budget, ignoring case, like payees.
    uniqueIndex("tags_budget_name_unique").on(t.workspaceId, sql`lower(${t.name})`),
    check("tags_color_hex", sql`${t.color} ~ '^#[0-9a-f]{6}$'`),
  ],
);

/** Tags of whole transactions (many-to-many). Each half of a transfer has its own. */
export const transactionTags = pgTable(
  "transaction_tags",
  {
    transactionId: uuid()
      .notNull()
      .references(() => transactions.id, { onDelete: "cascade" }),
    tagId: uuid()
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.transactionId, t.tagId] }), index().on(t.tagId)],
);

/** `once` = a single future-dated transaction. */
export const scheduleUnit = pgEnum("schedule_unit", ["once", "day", "week", "month", "year"]);

/**
 * Expected transactions (ADR 0013). `next_date` is the next occurrence that has not been entered
 * yet; `anchor_date` is where the series started (or was last re-dated by the user), so that
 * monthly and yearly series keep their day of month after short months. A finished schedule
 * (one-off, or past its end date) is deleted.
 */
export const scheduledTransactions = pgTable(
  "scheduled_transactions",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    /** The other account of a recurring transfer (ADR 0012); no payee then. */
    transferAccountId: uuid().references(() => accounts.id, { onDelete: "cascade" }),
    nextDate: date().notNull(),
    anchorDate: date().notNull(),
    frequencyUnit: scheduleUnit().notNull(),
    /** Every n units; 1 for `once`. */
    frequencyInterval: integer().notNull().default(1),
    /** Last date an occurrence may have (inclusive). */
    endDate: date(),
    /** Signed, from the point of view of `accountId`. */
    amount: money().notNull(),
    payeeId: uuid().references(() => payees.id, { onDelete: "set null" }),
    categoryId: uuid().references(() => categories.id, { onDelete: "set null" }),
    memo: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index().on(t.workspaceId),
    index().on(t.accountId, t.nextDate),
    index().on(t.transferAccountId),
    check("scheduled_transactions_interval_check", sql`${t.frequencyInterval} >= 1`),
    check(
      "scheduled_transactions_transfer_check",
      sql`${t.transferAccountId} is null or (${t.transferAccountId} <> ${t.accountId} and ${t.payeeId} is null)`,
    ),
  ],
);

// --- Bank import -------------------------------------------------------------

/**
 * Imported transactions the user deleted. The importer skips these import ids, so a deletion
 * isn't undone by the next sync's overlap window.
 */
export const ignoredImports = pgTable(
  "ignored_imports",
  {
    accountId: uuid()
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    importId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.accountId, t.importId] })],
);

export const ruleField = pgEnum("rule_field", ["payee", "memo"]);
export const ruleOperator = pgEnum("rule_operator", ["contains", "equals", "starts_with"]);

/**
 * Payee and category rules for imported transactions, applied in `sort_order`
 * (see `applyRules` in @budget-budget/core and docs/domain/data-model.md#rules).
 */
export const payeeRules = pgTable(
  "payee_rules",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    sortOrder: integer().notNull().default(0),
    /** What the condition looks at: the bank's payee name or the remittance text (memo). */
    field: ruleField().notNull(),
    operator: ruleOperator().notNull(),
    /** Compared case-insensitively, whitespace collapsed. */
    value: text().notNull(),
    /** Optional: the rule only matches this exact signed amount. */
    amount: money(),
    setPayeeId: uuid().references(() => payees.id, { onDelete: "set null" }),
    /** Instead of a payee: turns the transaction into a transfer to this account. */
    setTransferAccountId: uuid().references(() => accounts.id, { onDelete: "set null" }),
    setCategoryId: uuid().references(() => categories.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.workspaceId, t.sortOrder)],
);

/** Credentials of an Enable Banking application, registered by the user (ADR 0005). */
export const bankProviderCredentials = pgTable("bank_provider_credentials", {
  id: id(),
  /** One application per budget. */
  workspaceId: uuid()
    .notNull()
    .unique()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  provider: text().notNull().default("enable_banking"),
  applicationId: text().notNull(),
  /** Encrypted with SecretBox. */
  privateKeySealed: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const connectionStatus = pgEnum("connection_status", [
  "pending_authorization",
  "active",
  "expired",
  "revoked",
  "error",
]);

/** How often the scheduler syncs a connection (times per day; "off" = only "Sync now"). */
export const syncSchedule = pgEnum("sync_schedule", [
  "off",
  "daily",
  "twice_daily",
  "four_times_daily",
]);

/**
 * A consent at one bank. Survives re-authorization: only the session and
 * validity change, account mappings stay.
 */
export const bankConnections = pgTable("bank_connections", {
  id: id(),
  workspaceId: uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  credentialsId: uuid()
    .notNull()
    .references(() => bankProviderCredentials.id, { onDelete: "restrict" }),
  aspspName: text().notNull(),
  aspspCountry: text().notNull(),
  status: connectionStatus().notNull().default("pending_authorization"),
  sessionId: text(),
  validUntil: timestamp({ withTimezone: true }),
  /** Random value for the authorization redirect currently in flight. */
  pendingAuthState: text().unique(),
  syncSchedule: syncSchedule().notNull().default("twice_daily"),
  /** Healthchecks ping URL for this connection's scheduled import. */
  healthcheckUrl: text(),
  lastSyncedAt: timestamp({ withTimezone: true }),
  lastError: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** An account at the bank, optionally mapped to one of the budget's accounts. */
export const bankAccounts = pgTable(
  "bank_accounts",
  {
    id: id(),
    connectionId: uuid()
      .notNull()
      .references(() => bankConnections.id, { onDelete: "cascade" }),
    /** Enable Banking's account uid; may change on re-authorization, matched by IBAN then. */
    remoteUid: text().notNull(),
    iban: text(),
    name: text(),
    currency: text(),
    accountId: uuid()
      .unique()
      .references(() => accounts.id, { onDelete: "set null" }),
    /** Don't import transactions booked before this date. */
    importFrom: date(),
    /** Balance the bank reported at the last sync (minor units), compared with ours. */
    bankBalance: money(),
    bankBalanceAt: timestamp({ withTimezone: true }),
    /** Set when a re-authorization no longer returned this account; never deleted. */
    vanishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex().on(t.connectionId, t.remoteUid)],
);

export const importRunStatus = pgEnum("import_run_status", ["running", "succeeded", "failed"]);
export const importRunTrigger = pgEnum("import_run_trigger", [
  "scheduled",
  "manual",
  "reauthorization",
]);

export const importRuns = pgTable(
  "import_runs",
  {
    id: id(),
    connectionId: uuid()
      .notNull()
      .references(() => bankConnections.id, { onDelete: "cascade" }),
    status: importRunStatus().notNull().default("running"),
    trigger: importRunTrigger().notNull().default("scheduled"),
    startedAt: createdAt(),
    finishedAt: timestamp({ withTimezone: true }),
    stats: jsonb(),
    error: text(),
  },
  (t) => [index().on(t.connectionId, t.startedAt)],
);
