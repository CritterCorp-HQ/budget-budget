/**
 * Database schema. Conventions (see docs/domain/data-model.md):
 * - Amounts are bigint minor units (cents), mapped to JS numbers.
 * - Budget months are stored as the first day of the month (`date`).
 * - Everything a user can see belongs to exactly one budget.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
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

/** Shape matches better-auth's core `user` model so auth can map onto it (ADR 0007). */
export const users = pgTable("users", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull().unique(),
  emailVerified: boolean().notNull().default(false),
  image: text(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const budgetingMethod = pgEnum("budgeting_method", ["zero_based_envelope"]);

export const budgets = pgTable("budgets", {
  id: id(),
  name: text().notNull(),
  /** ISO 4217 code of the budget's main currency. */
  currency: text().notNull(),
  method: budgetingMethod().notNull().default("zero_based_envelope"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberRole = pgEnum("member_role", ["owner", "editor", "viewer"]);

export const budgetMembers = pgTable(
  "budget_members",
  {
    budgetId: uuid()
      .notNull()
      .references(() => budgets.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole().notNull().default("editor"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.budgetId, t.userId] })],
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
    budgetId: uuid()
      .notNull()
      .references(() => budgets.id, { onDelete: "cascade" }),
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
  (t) => [index().on(t.budgetId)],
);

// --- Categories & monthly assignments ---------------------------------------

export const categoryGroups = pgTable("category_groups", {
  id: id(),
  budgetId: uuid()
    .notNull()
    .references(() => budgets.id, { onDelete: "cascade" }),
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
    budgetId: uuid()
      .notNull()
      .references(() => budgets.id, { onDelete: "cascade" }),
    kind: categoryKind().notNull().default("regular"),
    /** Null only for the income category. */
    groupId: uuid().references(() => categoryGroups.id, { onDelete: "restrict" }),
    name: text().notNull(),
    sortOrder: integer().notNull().default(0),
    hidden: boolean().notNull().default(false),
  },
  (t) => [
    check("categories_group_matches_kind", sql`(${t.kind} = 'income') = (${t.groupId} is null)`),
    uniqueIndex("categories_one_income_per_budget").on(t.budgetId).where(sql`${t.kind} = 'income'`),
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

// --- Transactions ------------------------------------------------------------

export const payees = pgTable("payees", {
  id: id(),
  budgetId: uuid()
    .notNull()
    .references(() => budgets.id, { onDelete: "cascade" }),
  name: text().notNull(),
});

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
    /** The other side of a transfer between two of the budget's accounts. */
    transferTransactionId: uuid(),
    /** Stable id from the bank import, used to de-duplicate. */
    importId: text(),
    /** Raw data as received from the bank, kept for rules and debugging. */
    importData: jsonb(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.accountId, t.date), uniqueIndex().on(t.accountId, t.importId)],
);

// --- Bank import -------------------------------------------------------------

/** Credentials of an Enable Banking application, registered by the user (ADR 0005). */
export const bankProviderCredentials = pgTable("bank_provider_credentials", {
  id: id(),
  budgetId: uuid()
    .notNull()
    .references(() => budgets.id, { onDelete: "cascade" }),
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

/**
 * A consent at one bank. Survives re-authorization: only the session and
 * validity change, account mappings stay.
 */
export const bankConnections = pgTable("bank_connections", {
  id: id(),
  budgetId: uuid()
    .notNull()
    .references(() => budgets.id, { onDelete: "cascade" }),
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
  },
  (t) => [uniqueIndex().on(t.connectionId, t.remoteUid)],
);

export const importRunStatus = pgEnum("import_run_status", ["running", "succeeded", "failed"]);

export const importRuns = pgTable(
  "import_runs",
  {
    id: id(),
    connectionId: uuid()
      .notNull()
      .references(() => bankConnections.id, { onDelete: "cascade" }),
    status: importRunStatus().notNull().default("running"),
    startedAt: createdAt(),
    finishedAt: timestamp({ withTimezone: true }),
    stats: jsonb(),
    error: text(),
  },
  (t) => [index().on(t.connectionId, t.startedAt)],
);
