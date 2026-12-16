/**
 * The sync of one bank connection (docs/integrations/enable-banking.md#sync): fetch what the
 * bank booked, de-duplicate, match against hand-entered transactions, categorize, store the bank
 * balance, write the import run and report to Healthchecks.
 */
import {
  addDays,
  applyRules,
  findMatch,
  isPendingOccurrence,
  MATCH_WINDOW_DAYS,
  type MatchCandidate,
  type Rule,
} from "@budget-budget/core";
import { and, asc, eq, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import {
  accounts,
  bankAccounts,
  bankConnections,
  ignoredImports,
  importRuns,
  payeeRules,
  payees,
  transactionSplits,
  transactions,
} from "../db/schema.ts";
import type { EnableBankingClient } from "../integrations/enable-banking/client.ts";
import { EnableBankingError } from "../integrations/enable-banking/client.ts";
import type { PsuContext, Transaction } from "../integrations/enable-banking/types.ts";
import { HealthcheckPinger } from "../integrations/healthchecks/healthchecks.ts";
import { localToday, type Today } from "../lib/clock.ts";
import {
  advance,
  enterOccurrence,
  materializeDue,
  pendingForAccount,
  type ScheduleRow,
} from "../scheduled/materialize.ts";
import { loadPingPolicy } from "../system/healthchecks-allowlist.ts";
import { loadDebtLinks } from "../transactions/debt.ts";
import { payeeByName, type Tx } from "../transactions/payees.ts";
import { linkTransfer, ruleTransferTarget } from "../transactions/transfers.ts";
import { type BankDeps, loadEnableBankingClient } from "./credentials.ts";
import { chooseBalance, type MappedTransaction, mapTransactions, ruleSubject } from "./mapping.ts";

/**
 * How far before the last imported booking date each sync starts fetching. Banks book late and
 * reorder, so a transaction can show up a few days after its date; known ones are skipped by
 * import id, so the overlap only costs bytes. Matches the ±10 days of matching.
 */
export const OVERLAP_DAYS = MATCH_WINDOW_DAYS;

/** What an import can be matched to: an entered transaction, or a schedule's next occurrence. */
type MatchRef =
  | { kind: "transaction"; id: string; fromSchedule: boolean }
  | { kind: "occurrence"; schedule: ScheduleRow };

export type ImportRun = typeof importRuns.$inferSelect;
export type SyncTrigger = ImportRun["trigger"];

export interface SyncLogger {
  warn(obj: object, msg: string): void;
  error(obj: object, msg: string): void;
}

export type SyncDeps = BankDeps & {
  appUrl: string;
  log?: SyncLogger | undefined;
  /** Today's date in the container's time zone; tests pin it. */
  today?: Today | undefined;
};

export interface SyncOptions {
  trigger: SyncTrigger;
  /** Set when the user is present ("Sync now"): sent to the bank as PSU headers. */
  psu?: PsuContext | undefined;
}

export interface AccountStats {
  bankAccountId: string;
  accountId: string;
  /** Name of the mapped account at the time of the run. */
  name: string;
  /** Entries the bank returned. */
  fetched: number;
  /** New transactions created. */
  imported: number;
  /** Hand-entered transactions that took over an import id. */
  matched: number;
  /** Cancelled, before the import start, already known or deleted by the user. */
  skipped: number;
  error?: string;
}

export interface RunStats {
  accounts: AccountStats[];
}

export type SyncOutcome =
  | { kind: "not_found" }
  /** The connection is not in a state that can sync (pending authorization, revoked, …). */
  | { kind: "not_active"; status: string }
  /** Another sync of this connection is running right now. */
  | { kind: "busy" }
  | {
      kind: "done";
      run: ImportRun;
      /** A later attempt may succeed (outage, rate limit); false for expired consent and bugs. */
      retryable: boolean;
    };

/** Connections being synced by this process; a connection never syncs twice at once. */
const running = new Set<string>();

export async function syncConnection(
  deps: SyncDeps,
  connectionId: string,
  { trigger, psu }: SyncOptions,
): Promise<SyncOutcome> {
  if (running.has(connectionId)) return { kind: "busy" };
  running.add(connectionId);
  try {
    return await run(deps, connectionId, trigger, psu);
  } finally {
    running.delete(connectionId);
  }
}

async function run(
  deps: SyncDeps,
  connectionId: string,
  trigger: SyncTrigger,
  psu: PsuContext | undefined,
): Promise<SyncOutcome> {
  const { db, appUrl, log, today = localToday } = deps;
  const [connection] = await db
    .select()
    .from(bankConnections)
    .where(eq(bankConnections.id, connectionId));
  if (!connection) return { kind: "not_found" };

  const pinger = connection.healthcheckUrl
    ? new HealthcheckPinger(connection.healthcheckUrl, {
        ...deps.healthchecks,
        policy: () => loadPingPolicy(db),
        // No URL in the log: it contains the check's secret.
        onError: (failure) => log?.warn({ ...failure, connectionId }, "healthcheck ping failed"),
      })
    : null;
  const renewHint = `Bank access expired — renew it in Budget Budget: ${appUrl}/workspaces/${connection.workspaceId}/bank`;

  const consentLapsed =
    connection.status === "active" && connection.validUntil && connection.validUntil <= new Date();
  if (connection.status === "expired" || consentLapsed) {
    if (connection.status !== "expired") {
      await db
        .update(bankConnections)
        .set({ status: "expired", lastError: renewHint, updatedAt: new Date() })
        .where(eq(bankConnections.id, connectionId));
    }
    const [skipped] = await db
      .insert(importRuns)
      .values({ connectionId, trigger, status: "failed", finishedAt: new Date(), error: renewHint })
      .returning();
    if (!skipped) throw new Error("import run was not created");
    await pinger?.fail(skipped.id, renewHint);
    return { kind: "done", run: skipped, retryable: false };
  }
  if (connection.status !== "active") return { kind: "not_active", status: connection.status };

  const [created] = await db.insert(importRuns).values({ connectionId, trigger }).returning();
  if (!created) throw new Error("import run was not created");
  await pinger?.start(created.id);

  const stats: RunStats = { accounts: [] };
  let error: string | null = null;
  let retryable = false;
  let expired = false;

  try {
    const client = await loadEnableBankingClient(deps, connection.workspaceId);
    if (!client) throw new Error("No Enable Banking credentials are stored for this budget.");

    const mapped = await db
      .select({ bankAccount: bankAccounts, account: accounts })
      .from(bankAccounts)
      .innerJoin(accounts, eq(accounts.id, bankAccounts.accountId))
      .where(
        and(
          eq(bankAccounts.connectionId, connectionId),
          eq(accounts.workspaceId, connection.workspaceId),
          isNull(bankAccounts.vanishedAt),
        ),
      )
      .orderBy(asc(accounts.sortOrder), asc(accounts.name));

    // Due scheduled transactions first, so that an import on the due day finds them (ADR 0013).
    try {
      await materializeDue(db, { today: today(), workspaceId: connection.workspaceId, log });
    } catch (scheduledError) {
      log?.error({ error: scheduledError, connectionId }, "entering scheduled transactions failed");
    }

    const errors: string[] = [];
    for (const { bankAccount, account } of mapped) {
      const accountStats: AccountStats = {
        bankAccountId: bankAccount.id,
        accountId: account.id,
        name: account.name,
        fetched: 0,
        imported: 0,
        matched: 0,
        skipped: 0,
      };
      stats.accounts.push(accountStats);
      try {
        await syncAccount(
          { db, client, workspaceId: connection.workspaceId, psu, today },
          bankAccount,
          account,
          accountStats,
        );
      } catch (accountError) {
        if (accountError instanceof EnableBankingError && accountError.requiresReauthorization) {
          expired = true;
          accountStats.error = "Bank access was refused";
          throw accountError;
        }
        accountStats.error = describeError(accountError);
        errors.push(`${account.name}: ${accountStats.error}`);
        retryable ||= isTransient(accountError);
        log?.error(
          { error: accountError, connectionId, accountId: account.id },
          "account sync failed",
        );
      }
    }
    if (errors.length > 0) error = errors.join("; ");
  } catch (caught) {
    if (expired) {
      error = renewHint;
    } else {
      error = describeError(caught);
      retryable = isTransient(caught);
      log?.error({ error: caught, connectionId }, "sync failed");
    }
  }

  const finishedAt = new Date();
  const [finished] = await db
    .update(importRuns)
    .set({ status: error ? "failed" : "succeeded", finishedAt, stats, error })
    .where(eq(importRuns.id, created.id))
    .returning();
  if (!finished) throw new Error("import run vanished");

  await db
    .update(bankConnections)
    .set({
      ...(error ? {} : { lastSyncedAt: finishedAt }),
      lastError: error,
      ...(expired ? { status: "expired" as const } : {}),
      updatedAt: finishedAt,
    })
    .where(eq(bankConnections.id, connectionId));

  if (error) await pinger?.fail(created.id, error);
  else await pinger?.success(created.id, summarize(stats));
  return { kind: "done", run: finished, retryable };
}

interface AccountContext {
  db: SyncDeps["db"];
  client: EnableBankingClient;
  workspaceId: string;
  psu: PsuContext | undefined;
  today: Today;
}

async function syncAccount(
  { db, client, workspaceId, psu, today }: AccountContext,
  bankAccount: typeof bankAccounts.$inferSelect,
  account: typeof accounts.$inferSelect,
  stats: AccountStats,
) {
  const [{ last } = { last: null }] = await db
    .select({ last: max(transactions.date) })
    .from(transactions)
    .where(and(eq(transactions.accountId, account.id), isNotNull(transactions.importId)));
  const overlapStart = last ? addDays(last, -OVERLAP_DAYS) : null;
  const starts = [overlapStart, bankAccount.importFrom].filter((d) => d !== null);
  // ISO dates sort as strings: the later start wins.
  const dateFrom = starts.sort().at(-1);

  const feed: Transaction[] = [];
  for await (const tx of client.getTransactions(bankAccount.remoteUid, { dateFrom, psu })) {
    feed.push(tx);
  }
  // Whether the bank returns pending entries without being asked is not the same everywhere, so
  // they are requested explicitly and merged in. `null` = the bank can't say (the request
  // failed): nothing pending may be deleted then.
  const pendingFeed = await fetchPending(client, bankAccount.remoteUid, dateFrom, psu);
  if (pendingFeed) feed.push(...withoutDuplicates(feed, pendingFeed));
  stats.fetched = feed.length;

  const { mapped, skipped } = mapTransactions(feed);
  stats.skipped += skipped;
  const fresh = mapped
    .filter((tx) => {
      const before = bankAccount.importFrom !== null && tx.date < bankAccount.importFrom;
      if (before) stats.skipped++;
      return !before;
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  if (fresh.length > 0 || pendingFeed) {
    await db.transaction(async (tx) => {
      const handled = await reconcilePending(tx, account, fresh, stats);
      const rest = fresh.filter((t) => !handled.has(t.importId));
      if (rest.length > 0) await importTransactions(tx, workspaceId, account, rest, stats, today());
      if (pendingFeed) {
        const stillPending = new Set(mapped.filter((t) => t.pending).map((t) => t.importId));
        await dropVanishedPending(tx, account, stillPending, dateFrom);
      }
    });
  }

  const balance = chooseBalance(await client.getBalances(bankAccount.remoteUid, { psu }));
  if (balance) {
    await db
      .update(bankAccounts)
      .set({ bankBalance: balance.amount, bankBalanceAt: new Date() })
      .where(eq(bankAccounts.id, bankAccount.id));
  }
}

/** The bank's pending entries, or null if it refuses to list them (then nothing is known). */
async function fetchPending(
  client: EnableBankingClient,
  remoteUid: string,
  dateFrom: string | undefined,
  psu: PsuContext | undefined,
): Promise<Transaction[] | null> {
  const pending: Transaction[] = [];
  try {
    for await (const tx of client.getTransactions(remoteUid, { dateFrom, status: "PDNG", psu })) {
      pending.push(tx);
    }
  } catch (error) {
    if (error instanceof EnableBankingError && error.requiresReauthorization) throw error;
    return null;
  }
  return pending;
}

/** The entries of `extra` that are not already in `feed` (compared as received, one for one). */
function withoutDuplicates(feed: readonly Transaction[], extra: readonly Transaction[]) {
  const present = new Map<string, number>();
  for (const tx of feed) {
    const key = JSON.stringify(tx);
    present.set(key, (present.get(key) ?? 0) + 1);
  }
  return extra.filter((tx) => {
    const key = JSON.stringify(tx);
    const count = present.get(key) ?? 0;
    if (count === 0) return true;
    present.set(key, count - 1);
    return false;
  });
}

/** Changing the amount of a split transaction would leave its lines not adding up. */
const notSplit = sql`not exists (select 1 from ${transactionSplits} where ${transactionSplits.transactionId} = ${transactions.id})`;

/**
 * Pending transactions already imported meet the feed again (docs/integrations/enable-banking.md):
 * the same import id → still pending (date and amount follow the bank) or now booked; a booked
 * entry with a new id and exactly one pending row of the same amount within the matching window
 * → that row is the booking. Either way the row is kept (category, payee and memo stay) and
 * becomes a normal imported transaction. Returns the import ids dealt with here.
 */
async function reconcilePending(
  tx: Tx,
  account: typeof accounts.$inferSelect,
  fresh: readonly MappedTransaction[],
  stats: AccountStats,
): Promise<Set<string>> {
  const handled = new Set<string>();
  const rows = await tx
    .select({
      id: transactions.id,
      importId: transactions.importId,
      date: transactions.date,
      amount: transactions.amount,
    })
    .from(transactions)
    .where(and(eq(transactions.accountId, account.id), eq(transactions.pending, true)));
  if (rows.length === 0) return handled;

  const booking = (item: MappedTransaction) => ({
    pending: false,
    importId: item.importId,
    importData: item.raw,
    date: item.date,
    amount: sql`case when ${notSplit} then ${item.amount} else ${transactions.amount} end`,
    cleared: sql`case when ${transactions.cleared} = 'uncleared' then 'cleared'::cleared_state else ${transactions.cleared} end`,
    updatedAt: new Date(),
  });

  const open = new Map(rows.map((row) => [row.id, row]));
  const byImportId = new Map(rows.map((row) => [row.importId, row]));
  for (const item of fresh) {
    const row = byImportId.get(item.importId);
    if (!row) continue;
    handled.add(item.importId);
    open.delete(row.id);
    if (item.pending) {
      await tx
        .update(transactions)
        .set({
          importData: item.raw,
          date: item.date,
          amount: sql`case when ${notSplit} then ${item.amount} else ${transactions.amount} end`,
          updatedAt: new Date(),
        })
        .where(eq(transactions.id, row.id));
      stats.skipped++;
    } else {
      await tx.update(transactions).set(booking(item)).where(eq(transactions.id, row.id));
      stats.matched++;
    }
  }

  // Booked entries the account has not seen yet (overlap: known ones must not take a pending row).
  const booked = fresh.filter((item) => !item.pending && !handled.has(item.importId));
  if (booked.length === 0 || open.size === 0) return handled;
  const known = new Set(
    (
      await tx
        .select({ importId: transactions.importId })
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, account.id),
            inArray(
              transactions.importId,
              booked.map((item) => item.importId),
            ),
          ),
        )
    ).map((r) => r.importId),
  );
  const candidates: MatchCandidate<string>[] = [...open.values()].map(({ id, date, amount }) => ({
    id,
    date,
    amount,
  }));
  for (const item of booked) {
    if (known.has(item.importId)) continue;
    const match = findMatch(item, candidates);
    if (match === null) continue;
    candidates.splice(
      candidates.findIndex((c) => c.id === match),
      1,
    );
    await tx.update(transactions).set(booking(item)).where(eq(transactions.id, match));
    handled.add(item.importId);
    stats.matched++;
  }
  return handled;
}

/**
 * Deletes pending transactions the bank no longer lists (cancelled, expired, or booked in a way
 * that could not be matched; the booking then comes in as a new transaction). Only rows inside the
 * fetched date range are judged, and the other half of a transfer goes with them.
 */
async function dropVanishedPending(
  tx: Tx,
  account: typeof accounts.$inferSelect,
  stillPending: ReadonlySet<string>,
  dateFrom: string | undefined,
) {
  const rows = await tx
    .select({
      id: transactions.id,
      importId: transactions.importId,
      transferTransactionId: transactions.transferTransactionId,
    })
    .from(transactions)
    .where(
      and(
        eq(transactions.accountId, account.id),
        eq(transactions.pending, true),
        ...(dateFrom ? [sql`${transactions.date} >= ${dateFrom}`] : []),
      ),
    );
  const ids = rows
    .filter((row) => !row.importId || !stillPending.has(row.importId))
    .flatMap((row) => (row.transferTransactionId ? [row.id, row.transferTransactionId] : [row.id]));
  if (ids.length > 0) await tx.delete(transactions).where(inArray(transactions.id, ids));
}

async function importTransactions(
  tx: Tx,
  workspaceId: string,
  account: typeof accounts.$inferSelect,
  fresh: ReturnType<typeof mapTransactions>["mapped"],
  stats: AccountStats,
  today: string,
) {
  const importIds = fresh.map((t) => t.importId);
  const known = new Set(
    (
      await tx
        .select({ importId: transactions.importId })
        .from(transactions)
        .where(
          and(eq(transactions.accountId, account.id), inArray(transactions.importId, importIds)),
        )
    ).map((r) => r.importId),
  );
  const ignored = new Set(
    (
      await tx
        .select({ importId: ignoredImports.importId })
        .from(ignoredImports)
        .where(
          and(
            eq(ignoredImports.accountId, account.id),
            inArray(ignoredImports.importId, importIds),
          ),
        )
    ).map((r) => r.importId),
  );
  const todo = fresh.filter((t) => {
    const skip = known.has(t.importId) || ignored.has(t.importId);
    if (skip) stats.skipped++;
    return !skip;
  });
  if (todo.length === 0) return;

  // Transactions an import may take over (ADR 0011): hand-entered ones, transfer halves included
  // (ADR 0012), and scheduled ones. Besides entered transactions the candidates are the next
  // occurrences of schedules that are not due yet: the bank may book before the due date
  // (ADR 0013). Exactly one candidate overall may match.
  const first = todo[0]?.date ?? "";
  const lastDate = todo[todo.length - 1]?.date ?? "";
  const candidates: MatchCandidate<MatchRef>[] = (
    await tx
      .select({
        id: transactions.id,
        date: transactions.date,
        amount: transactions.amount,
        fromSchedule: transactions.fromSchedule,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.accountId, account.id),
          isNull(transactions.importId),
          eq(transactions.startingBalance, false),
          sql`${transactions.date} between ${addDays(first, -MATCH_WINDOW_DAYS)} and ${addDays(lastDate, MATCH_WINDOW_DAYS)}`,
        ),
      )
  ).map(({ id, date, amount, fromSchedule }) => ({
    id: { kind: "transaction" as const, id, fromSchedule },
    date,
    amount,
  }));
  const occurrenceCandidate = (schedule: ScheduleRow): MatchCandidate<MatchRef> => ({
    id: { kind: "occurrence", schedule },
    date: schedule.nextDate,
    // The other account of a transfer sees it from its side.
    amount: schedule.accountId === account.id ? schedule.amount : -schedule.amount,
  });
  for (const schedule of await pendingForAccount(tx, account.id, today)) {
    candidates.push(occurrenceCandidate(schedule));
  }

  const rules: Rule[] = await tx
    .select({
      id: payeeRules.id,
      field: payeeRules.field,
      operator: payeeRules.operator,
      value: payeeRules.value,
      amount: payeeRules.amount,
      setPayeeId: payeeRules.setPayeeId,
      setTransferAccountId: payeeRules.setTransferAccountId,
      setCategoryId: payeeRules.setCategoryId,
    })
    .from(payeeRules)
    .where(eq(payeeRules.workspaceId, workspaceId))
    .orderBy(asc(payeeRules.sortOrder), asc(payeeRules.createdAt));

  // A debt category (ADR 0020) turns an import into a transfer to its account, once inserted.
  const debtLinks = account.onBudget ? await loadDebtLinks(tx, workspaceId) : [];

  const rememberedCategory = new Map<string, string | null>();
  async function lastCategoryOf(payeeId: string) {
    if (!rememberedCategory.has(payeeId)) {
      const [row] = await tx
        .select({ id: payees.lastCategoryId })
        .from(payees)
        .where(eq(payees.id, payeeId));
      rememberedCategory.set(payeeId, row?.id ?? null);
    }
    return rememberedCategory.get(payeeId) ?? null;
  }

  for (const item of todo) {
    const match = findMatch(item, candidates);
    // Pending entries never take over anything: the user's own row stays, and the booking will
    // match it like before. Showing the pending entry as well would count the payment twice.
    if (item.pending && match !== null) {
      stats.skipped++;
      continue;
    }
    if (match !== null) {
      candidates.splice(
        candidates.findIndex((c) => c.id === match),
        1,
      );
      if (match.kind === "transaction") {
        await tx
          .update(transactions)
          .set({
            importId: item.importId,
            importData: item.raw,
            // A scheduled transaction was expected: the import confirms it (ADR 0013). Anything
            // else the user entered by hand shows up in the review (ADR 0011).
            ...(!match.fromSchedule && { approved: false }),
            cleared: sql`case when ${transactions.cleared} = 'uncleared' then 'cleared'::cleared_state else ${transactions.cleared} end`,
            updatedAt: new Date(),
          })
          .where(eq(transactions.id, match.id));
        stats.matched++;
        continue;
      }
      // The bank booked before the due date: enter the occurrence now, with the import id, and
      // move the schedule on so the due day doesn't enter it again.
      const { schedule } = match;
      const entered = await enterOccurrence(tx, schedule, schedule.nextDate, {
        importId: item.importId,
        importData: item.raw,
        accountId: account.id,
      });
      const advanced = await advance(tx, schedule);
      // A weekly schedule may have its following occurrence in the window as well.
      if (advanced && isPendingOccurrence(advanced.nextDate, today)) {
        candidates.push(occurrenceCandidate(advanced));
      }
      if (entered.imported) {
        stats.matched++;
        continue;
      }
      // The half in this account is a different import already (a linked transfer): fall through
      // and import this one as a new transaction.
    }

    const outcome = applyRules(rules, ruleSubject(item.raw, item.amount));
    // A rule's transfer action replaces the payee; an unusable target (closed, own account)
    // counts as no action, so the bank's payee is kept.
    // Pending entries are never linked as transfers: they may vanish again.
    const ruleTransfer = await ruleTransferTarget(
      tx,
      workspaceId,
      account.id,
      item.pending ? null : outcome.transferAccountId,
    );
    const payeeId = ruleTransfer
      ? null
      : (outcome.payeeId ??
        (item.payee ? ((await payeeByName(tx, workspaceId, item.payee)) ?? null) : null));
    // Tracking accounts have no categories (docs/domain/data-model.md).
    let categoryId = account.onBudget
      ? (outcome.categoryId ?? (payeeId ? await lastCategoryOf(payeeId) : null))
      : null;
    let debt = categoryId ? debtLinks.find((l) => l.categoryId === categoryId) : undefined;
    // Nothing can be transferred to a closed account: the import waits in the review instead.
    // The same goes for a pending one, which is not linked yet.
    if (debt?.closed || (debt && item.pending)) categoryId = null;
    // A transfer rule decides the target; a debt category of another account can't stay.
    if (ruleTransfer) {
      if (debt && debt.accountId !== ruleTransfer) categoryId = null;
      debt = undefined;
    }
    const transferTo =
      ruleTransfer ?? (debt && !debt.closed && !item.pending ? debt.accountId : null);
    const inserted = await tx
      .insert(transactions)
      .values({
        accountId: account.id,
        date: item.date,
        amount: item.amount,
        payeeId,
        categoryId,
        memo: item.memo,
        cleared: item.pending ? "uncleared" : "cleared",
        approved: false,
        pending: item.pending,
        importId: item.importId,
        importData: item.raw,
      })
      .onConflictDoNothing()
      .returning({ id: transactions.id });
    const [created] = inserted;
    if (created) {
      stats.imported++;
      if (transferTo) await linkTransfer(tx, workspaceId, created.id, transferTo);
    } else stats.skipped++;
  }
}

/** Short text for the Healthchecks ping body. */
export function summarize(stats: RunStats): string {
  const total = (key: "imported" | "matched") => stats.accounts.reduce((sum, a) => sum + a[key], 0);
  const lines = [
    `${stats.accounts.length} account(s): ${total("imported")} new, ${total("matched")} matched`,
    ...stats.accounts.map(
      (a) =>
        `${a.name}: ${a.imported} new, ${a.matched} matched, ${a.skipped} skipped of ${a.fetched}`,
    ),
  ];
  return lines.join("\n");
}

function describeError(error: unknown): string {
  if (error instanceof EnableBankingError) {
    const body = error.body;
    const detail =
      body && typeof body === "object" && "message" in body ? ` (${String(body.message)})` : "";
    return `${error.message}${detail}`;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Outages, rate limits and network failures are worth retrying; everything else isn't. */
export function isTransient(error: unknown): boolean {
  if (error instanceof EnableBankingError) {
    return error.status === 429 || error.status === 408 || error.status >= 500;
  }
  return (
    error instanceof TypeError ||
    (error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError"))
  );
}
