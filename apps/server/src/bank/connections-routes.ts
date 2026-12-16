/**
 * Bank connections (docs/integrations/enable-banking.md): link a bank, map its accounts, renew
 * consent, per-connection schedule and Healthchecks URL.
 *
 * - `/api/workspaces/:workspaceId/bank/…`: aspsps, connections, accounts, attention (viewers read,
 *   editors write).
 * - `/api/bank/callback`: where the bank sends the user's browser back; needs the session cookie.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import {
  type authMiddleware,
  hasRole,
  type MemberRole,
  type SessionEnv,
} from "../auth/middleware.ts";
import { loadBudgetSettings } from "../budget-settings/routes.ts";
import type { Database } from "../db/client.ts";
import {
  accounts,
  accountType,
  bankAccounts,
  bankConnections,
  bankProviderCredentials,
  syncSchedule,
  transactions,
  workspaceMembers,
} from "../db/schema.ts";
import {
  type EnableBankingClient,
  EnableBankingError,
} from "../integrations/enable-banking/client.ts";
import type { SessionAccount } from "../integrations/enable-banking/types.ts";
import {
  checkPingUrl,
  HealthcheckPinger,
  type HealthchecksDeps,
  testPing,
} from "../integrations/healthchecks/healthchecks.ts";
import { calendarDate } from "../lib/schemas.ts";
import type { SecretBox } from "../lib/secret-box.ts";
import { jsonBody, queryParams } from "../lib/validate.ts";
import { loadPingPolicy } from "../system/healthchecks-allowlist.ts";
import { loadEnableBankingClient } from "./credentials.ts";
import type { Importer } from "./importer.ts";

const DAY_MS = 86_400_000;
/** Warn this many days before the consent runs out. */
export const EXPIRY_WARNING_DAYS = 14;
/** Used when the bank doesn't state its maximum consent validity. */
const FALLBACK_VALIDITY_DAYS = 90;
const SUGGESTED_LOOKBACK_DAYS = 30;

const uuid = z.uuid();
const defaultOnBudget = (t: (typeof accountType.enumValues)[number]) =>
  t !== "loan" && t !== "investment";

const validityDays = z.number().int().min(1).max(730).optional();
const startLinking = z.object({
  aspspName: z.string().trim().min(1).max(200),
  aspspCountry: z.string().trim().length(2).toUpperCase(),
  validityDays,
});
const reauthorize = z.object({ validityDays });
const aspspsQuery = z.object({ country: z.string().trim().length(2).toUpperCase().default("DE") });
const mapAccount = z.union([
  z.object({ accountId: z.uuid().nullable(), importFrom: calendarDate.nullable().optional() }),
  z.object({
    create: z.object({
      name: z.string().trim().min(1).max(100),
      type: z.enum(accountType.enumValues),
      onBudget: z.boolean().optional(),
    }),
    importFrom: calendarDate.nullable().optional(),
  }),
]);
/** Syntax only (http/https URL); which addresses are allowed is checked in the handler. */
const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const { protocol } = new URL(value);
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  });
const patchConnection = z.object({
  syncSchedule: z.enum(syncSchedule.enumValues).optional(),
  healthcheckUrl: httpUrl.nullable().optional(),
});

const iso = (d: Date | null) => d?.toISOString() ?? null;
const daysUntil = (d: Date, now: Date) => Math.ceil((d.getTime() - now.getTime()) / DAY_MS);

/** An `active` connection whose consent has run out is `expired`, even if no sync noticed yet. */
function effectiveStatus(status: string, validUntil: Date | null, now: Date) {
  return status === "active" && validUntil && validUntil <= now ? "expired" : status;
}

function apiMessage(error: EnableBankingError) {
  const body = error.body;
  if (body && typeof body === "object") {
    const { message, error: code } = body as { message?: unknown; error?: unknown };
    if (typeof message === "string") return message;
    if (typeof code === "string") return code;
  }
  return error.message;
}

const providerError = (error: unknown) =>
  error instanceof EnableBankingError
    ? { error: "provider_error" as const, message: apiMessage(error) }
    : { error: "provider_unreachable" as const, message: String(error) };

export function bankConnectionRoutes({
  db,
  appUrl,
  secrets,
  fetch,
  importer,
  healthchecks,
  mw: { requireSession, requireWorkspaceRole },
}: {
  db: Database;
  appUrl: string;
  secrets: SecretBox;
  fetch: typeof globalThis.fetch;
  importer: Importer;
  healthchecks?: HealthchecksDeps | undefined;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const redirectUrl = `${appUrl.replace(/\/+$/, "")}/api/bank/callback`;
  const deps = { db, secrets, fetch };
  const pingPolicy = () => loadPingPolicy(db);
  const notFound = { error: "not_found" as const };
  const noCredentials = { error: "no_credentials" as const };
  const bankPage = (workspaceId: string, query: Record<string, string>) =>
    `/workspaces/${workspaceId}/bank?${new URLSearchParams(query)}`;

  async function ownConnection(workspaceId: string, id: string) {
    if (!uuid.safeParse(id).success) return undefined;
    const [row] = await db
      .select()
      .from(bankConnections)
      .where(and(eq(bankConnections.workspaceId, workspaceId), eq(bankConnections.id, id)));
    return row;
  }

  /** Starts an authorization at the bank and returns the URL to send the browser to. */
  async function authorize(
    client: EnableBankingClient,
    connection: { id: string; aspspName: string; aspspCountry: string },
    days: number | undefined,
  ) {
    const banks = await client.listAspsps(connection.aspspCountry);
    const bank = banks.find((b) => b.name === connection.aspspName);
    if (!bank) return { error: "unknown_bank" as const };
    // As long as the bank allows by default: every renewal is a trip through the bank's login.
    const max = bank.maximum_consent_validity;
    const wantedSeconds = days === undefined ? undefined : days * 86_400;
    const seconds =
      wantedSeconds === undefined
        ? (max ?? FALLBACK_VALIDITY_DAYS * 86_400)
        : max
          ? Math.min(max, wantedSeconds)
          : wantedSeconds;
    const state = randomBytes(24).toString("base64url");
    await db
      .update(bankConnections)
      .set({ pendingAuthState: state, updatedAt: new Date() })
      .where(eq(bankConnections.id, connection.id));
    const { url } = await client.startAuthorization({
      access: { valid_until: new Date(Date.now() + seconds * 1000).toISOString() },
      aspsp: { name: connection.aspspName, country: connection.aspspCountry },
      state,
      redirect_url: redirectUrl,
      psu_type: "personal",
    });
    return { url };
  }

  /** Matches the session's accounts to our rows (uid, then IBAN), adds new ones, flags vanished. */
  async function upsertBankAccounts(connectionId: string, returned: SessionAccount[]) {
    await db.transaction(async (tx) => {
      const existing = await tx
        .select()
        .from(bankAccounts)
        .where(eq(bankAccounts.connectionId, connectionId));
      const unmatched = new Map(existing.map((row) => [row.id, row]));
      for (const account of returned) {
        const iban = account.account_id?.iban ?? null;
        const available = [...unmatched.values()];
        const match =
          available.find((r) => r.remoteUid === account.uid) ??
          (iban ? available.find((r) => r.iban === iban) : undefined);
        const fields = {
          remoteUid: account.uid,
          iban,
          name: account.name ?? iban,
          currency: account.currency ?? null,
          vanishedAt: null,
        };
        if (match) {
          unmatched.delete(match.id);
          await tx.update(bankAccounts).set(fields).where(eq(bankAccounts.id, match.id));
        } else {
          await tx.insert(bankAccounts).values({ connectionId, ...fields });
        }
      }
      const gone = [...unmatched.values()].filter((r) => r.vanishedAt === null).map((r) => r.id);
      if (gone.length > 0) {
        await tx
          .update(bankAccounts)
          .set({ vanishedAt: new Date() })
          .where(inArray(bankAccounts.id, gone));
      }
    });
  }

  /** Default import start: 30 days back when the account has history (matching catches the overlap). */
  async function suggestedImportFrom(accountId: string | null) {
    if (!accountId) return null;
    const [row] = await db
      .select({ id: transactions.id })
      .from(transactions)
      .where(eq(transactions.accountId, accountId))
      .limit(1);
    if (!row) return null;
    return new Date(Date.now() - SUGGESTED_LOOKBACK_DAYS * DAY_MS).toISOString().slice(0, 10);
  }

  /**
   * The ping URL is a secret (anyone who has it can report the check as up or down), so only
   * editors see it; everybody else just learns that one is set.
   */
  async function listConnections(workspaceId: string, role: MemberRole, connectionId?: string) {
    const canSeePingUrl = hasRole(role, "editor");
    const rows = await db
      .select()
      .from(bankConnections)
      .where(
        and(
          eq(bankConnections.workspaceId, workspaceId),
          connectionId ? eq(bankConnections.id, connectionId) : undefined,
        ),
      )
      .orderBy(asc(bankConnections.createdAt));
    const ids = rows.map((r) => r.id);
    const accountRows =
      ids.length === 0
        ? []
        : await db
            .select({ bank: bankAccounts, accountName: accounts.name })
            .from(bankAccounts)
            .leftJoin(accounts, eq(accounts.id, bankAccounts.accountId))
            .where(inArray(bankAccounts.connectionId, ids))
            .orderBy(asc(bankAccounts.name), asc(bankAccounts.id));
    const now = new Date();
    const result = [];
    for (const row of rows) {
      const list = [];
      for (const { bank, accountName } of accountRows.filter(
        (a) => a.bank.connectionId === row.id,
      )) {
        list.push({
          id: bank.id,
          remoteUid: bank.remoteUid,
          iban: bank.iban,
          name: bank.name,
          currency: bank.currency,
          accountId: bank.accountId,
          accountName,
          importFrom: bank.importFrom,
          suggestedImportFrom: await suggestedImportFrom(bank.accountId),
          vanishedAt: iso(bank.vanishedAt),
        });
      }
      result.push({
        id: row.id,
        aspspName: row.aspspName,
        aspspCountry: row.aspspCountry,
        status: effectiveStatus(row.status, row.validUntil, now),
        validUntil: iso(row.validUntil),
        daysRemaining: row.validUntil ? Math.max(0, daysUntil(row.validUntil, now)) : null,
        syncSchedule: row.syncSchedule,
        healthcheckUrl: canSeePingUrl ? row.healthcheckUrl : null,
        healthcheckConfigured: row.healthcheckUrl !== null,
        lastSyncedAt: iso(row.lastSyncedAt),
        lastError: row.lastError,
        bankAccounts: list,
      });
    }
    return result;
  }

  return new Hono<SessionEnv>()
    .get(
      "/workspaces/:workspaceId/bank/aspsps",
      requireSession,
      requireWorkspaceRole("editor"),
      queryParams(aspspsQuery),
      async (c) => {
        const client = await loadEnableBankingClient(deps, c.get("workspace").id);
        if (!client) return c.json(noCredentials, 409);
        try {
          const banks = await client.listAspsps(c.req.valid("query").country);
          return c.json({
            aspsps: banks.map((b) => ({
              name: b.name,
              country: b.country,
              logo: b.logo ?? null,
              maximumConsentValidityDays: b.maximum_consent_validity
                ? Math.floor(b.maximum_consent_validity / 86_400)
                : null,
            })),
          });
        } catch (error) {
          return c.json(providerError(error), 502);
        }
      },
    )
    .get(
      "/workspaces/:workspaceId/bank/connections",
      requireSession,
      requireWorkspaceRole("viewer"),
      async (c) =>
        c.json({ connections: await listConnections(c.get("workspace").id, c.get("role")) }),
    )
    .get(
      "/workspaces/:workspaceId/bank/attention",
      requireSession,
      requireWorkspaceRole("viewer"),
      async (c) => {
        const rows = await listConnections(c.get("workspace").id, c.get("role"));
        const attention = rows
          .filter(
            (r) =>
              r.status === "expired" ||
              r.status === "revoked" ||
              r.status === "error" ||
              (r.status === "active" &&
                r.daysRemaining !== null &&
                r.daysRemaining <= EXPIRY_WARNING_DAYS),
          )
          .map((r) => ({
            id: r.id,
            aspspName: r.aspspName,
            status: r.status,
            validUntil: r.validUntil,
            daysRemaining: r.daysRemaining,
            lastError: r.lastError,
          }));
        return c.json({ connections: attention });
      },
    )
    .post(
      "/workspaces/:workspaceId/bank/connections",
      requireSession,
      requireWorkspaceRole("editor"),
      jsonBody(startLinking),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const input = c.req.valid("json");
        const client = await loadEnableBankingClient(deps, workspaceId);
        if (!client) return c.json(noCredentials, 409);
        const [credentials] = await db
          .select({ id: bankProviderCredentials.id })
          .from(bankProviderCredentials)
          .where(eq(bankProviderCredentials.workspaceId, workspaceId));
        if (!credentials) return c.json(noCredentials, 409);
        const [created] = await db
          .insert(bankConnections)
          .values({
            workspaceId,
            credentialsId: credentials.id,
            aspspName: input.aspspName,
            aspspCountry: input.aspspCountry,
          })
          .returning({ id: bankConnections.id });
        if (!created) throw new Error("connection insert returned nothing");
        try {
          const result = await authorize(
            client,
            { id: created.id, aspspName: input.aspspName, aspspCountry: input.aspspCountry },
            input.validityDays,
          );
          if ("error" in result) {
            await db.delete(bankConnections).where(eq(bankConnections.id, created.id));
            return c.json(result, 400);
          }
          return c.json({ url: result.url, connectionId: created.id }, 201);
        } catch (error) {
          await db.delete(bankConnections).where(eq(bankConnections.id, created.id));
          return c.json(providerError(error), 502);
        }
      },
    )
    .post(
      "/workspaces/:workspaceId/bank/connections/:connectionId/reauthorize",
      requireSession,
      requireWorkspaceRole("editor"),
      jsonBody(reauthorize),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const connection = await ownConnection(workspaceId, c.req.param("connectionId"));
        if (!connection) return c.json(notFound, 404);
        const client = await loadEnableBankingClient(deps, workspaceId);
        if (!client) return c.json(noCredentials, 409);
        try {
          const result = await authorize(client, connection, c.req.valid("json").validityDays);
          if ("error" in result) return c.json(result, 400);
          return c.json({ url: result.url });
        } catch (error) {
          return c.json(providerError(error), 502);
        }
      },
    )
    .put(
      "/workspaces/:workspaceId/bank/connections/:connectionId/accounts/:bankAccountId",
      requireSession,
      requireWorkspaceRole("editor"),
      jsonBody(mapAccount),
      async (c) => {
        const budget = c.get("workspace");
        const connection = await ownConnection(budget.id, c.req.param("connectionId"));
        const bankAccountId = c.req.param("bankAccountId");
        if (!connection || !uuid.safeParse(bankAccountId).success) return c.json(notFound, 404);
        const [bank] = await db
          .select()
          .from(bankAccounts)
          .where(
            and(eq(bankAccounts.id, bankAccountId), eq(bankAccounts.connectionId, connection.id)),
          );
        if (!bank) return c.json(notFound, 404);
        const input = c.req.valid("json");

        let target: string | null;
        if ("create" in input) {
          const { create } = input;
          target = await db.transaction(async (tx) => {
            const [last] = await tx
              .select({ max: sql<number>`coalesce(max(${accounts.sortOrder}), -1)::int` })
              .from(accounts)
              .where(eq(accounts.workspaceId, budget.id));
            const [row] = await tx
              .insert(accounts)
              .values({
                workspaceId: budget.id,
                name: create.name,
                type: create.type,
                onBudget: create.onBudget ?? defaultOnBudget(create.type),
                currency: (await loadBudgetSettings(tx, budget.id)).currency,
                sortOrder: (last?.max ?? -1) + 1,
              })
              .returning({ id: accounts.id });
            return row?.id ?? null;
          });
        } else {
          target = input.accountId;
          if (target) {
            const [account] = await db
              .select({ id: accounts.id, closedAt: accounts.closedAt })
              .from(accounts)
              .where(and(eq(accounts.workspaceId, budget.id), eq(accounts.id, target)));
            if (!account) return c.json({ error: "invalid_reference" as const }, 400);
            if (account.closedAt) return c.json({ error: "account_closed" as const }, 409);
            const [taken] = await db
              .select({ id: bankAccounts.id })
              .from(bankAccounts)
              .where(and(eq(bankAccounts.accountId, target), ne(bankAccounts.id, bank.id)));
            if (taken) return c.json({ error: "already_mapped" as const }, 409);
          }
        }

        const changed = target !== bank.accountId;
        const importFrom =
          input.importFrom !== undefined
            ? input.importFrom
            : changed
              ? await suggestedImportFrom(target)
              : bank.importFrom;
        await db
          .update(bankAccounts)
          .set({ accountId: target, importFrom: target ? importFrom : null })
          .where(eq(bankAccounts.id, bank.id));
        const [updated] = await listConnections(budget.id, c.get("role"), connection.id);
        return c.json({ connection: updated });
      },
    )
    .patch(
      "/workspaces/:workspaceId/bank/connections/:connectionId",
      requireSession,
      requireWorkspaceRole("editor"),
      jsonBody(patchConnection),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const connection = await ownConnection(workspaceId, c.req.param("connectionId"));
        if (!connection) return c.json(notFound, 404);
        const input = c.req.valid("json");
        if (input.healthcheckUrl) {
          // Same answer for a private address and for a name that does not resolve.
          const verdict = await checkPingUrl(
            input.healthcheckUrl,
            await pingPolicy(),
            healthchecks?.resolve,
          );
          if (verdict !== "ok") {
            return c.json(
              {
                error:
                  verdict === "invalid"
                    ? ("healthcheck_url_invalid" as const)
                    : ("healthcheck_url_not_allowed" as const),
              },
              400,
            );
          }
        }
        await db
          .update(bankConnections)
          .set({
            ...(input.syncSchedule !== undefined && { syncSchedule: input.syncSchedule }),
            ...(input.healthcheckUrl !== undefined && { healthcheckUrl: input.healthcheckUrl }),
            updatedAt: new Date(),
          })
          .where(eq(bankConnections.id, connection.id));
        if (input.syncSchedule !== undefined && input.syncSchedule !== connection.syncSchedule) {
          await importer.reschedule(connection.id);
        }
        const [updated] = await listConnections(workspaceId, c.get("role"), connection.id);
        return c.json({ connection: updated });
      },
    )
    .post(
      "/workspaces/:workspaceId/bank/connections/:connectionId/test-ping",
      requireSession,
      requireWorkspaceRole("editor"),
      async (c) => {
        const connection = await ownConnection(c.get("workspace").id, c.req.param("connectionId"));
        if (!connection) return c.json(notFound, 404);
        if (!connection.healthcheckUrl) {
          return c.json({ error: "no_healthcheck_url" as const }, 409);
        }
        // Only ok / failed / rejected leave the server: no status codes, error texts or hosts
        // (an oracle for the network behind us), and a failure always takes the same time.
        const pinger = new HealthcheckPinger(connection.healthcheckUrl, {
          ...healthchecks,
          policy: pingPolicy,
        });
        const result = await testPing(
          pinger,
          randomUUID(),
          `Test ping from Budget Budget (${connection.aspspName}). Pings reach Healthchecks.`,
          healthchecks,
        );
        return c.json({ result });
      },
    )
    .delete(
      "/workspaces/:workspaceId/bank/connections/:connectionId",
      requireSession,
      requireWorkspaceRole("editor"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const connection = await ownConnection(workspaceId, c.req.param("connectionId"));
        if (!connection) return c.json(notFound, 404);
        if (connection.sessionId) {
          try {
            const client = await loadEnableBankingClient(deps, workspaceId);
            await client?.deleteSession(connection.sessionId);
          } catch {
            // Already gone or the bank is unreachable: the local state is what matters.
          }
        }
        // Mapped accounts stay as manual accounts (bank_accounts cascade, accounts untouched).
        await db.delete(bankConnections).where(eq(bankConnections.id, connection.id));
        await importer.reschedule(connection.id);
        return c.body(null, 204);
      },
    )
    .get("/bank/callback", requireSession, async (c) => {
      const user = c.get("user");
      const state = c.req.query("state");
      const code = c.req.query("code");
      const error = c.req.query("error");
      if (!state) return c.redirect("/");
      const [found] = await db
        .select({ connection: bankConnections, role: workspaceMembers.role })
        .from(bankConnections)
        .innerJoin(
          workspaceMembers,
          and(
            eq(workspaceMembers.workspaceId, bankConnections.workspaceId),
            eq(workspaceMembers.userId, user.id),
          ),
        )
        .where(eq(bankConnections.pendingAuthState, state));
      // Unknown state or no edit rights: don't reveal which.
      if (!found || !hasRole(found.role, "editor")) return c.redirect("/");
      const { connection } = found;
      const workspaceId = connection.workspaceId;
      const fail = async (reason: string) => {
        if (!connection.sessionId) {
          // A link that never completed leaves nothing behind.
          await db.delete(bankConnections).where(eq(bankConnections.id, connection.id));
          return c.redirect(bankPage(workspaceId, { bankError: reason }));
        }
        // A renewal keeps the old session.
        await db
          .update(bankConnections)
          .set({ pendingAuthState: null, updatedAt: new Date() })
          .where(eq(bankConnections.id, connection.id));
        return c.redirect(bankPage(workspaceId, { connection: connection.id, bankError: reason }));
      };
      if (error || !code) return fail(error ?? "missing_code");

      const client = await loadEnableBankingClient(deps, workspaceId);
      if (!client) return fail("no_credentials");
      let session: Awaited<ReturnType<EnableBankingClient["createSession"]>>;
      try {
        session = await client.createSession(code);
      } catch (e) {
        return fail(e instanceof EnableBankingError ? "session_rejected" : "provider_unreachable");
      }
      const oldSessionId = connection.sessionId;
      await db
        .update(bankConnections)
        .set({
          sessionId: session.session_id,
          validUntil: new Date(session.access.valid_until),
          status: "active",
          pendingAuthState: null,
          lastError: null,
          updatedAt: new Date(),
        })
        .where(eq(bankConnections.id, connection.id));
      await upsertBankAccounts(connection.id, session.accounts);
      if (oldSessionId && oldSessionId !== session.session_id) {
        try {
          await client.deleteSession(oldSessionId);
        } catch {
          // The old consent may already be expired.
        }
      }
      // Active now: start its schedule; after a renewal also close the gap right away.
      await importer.reschedule(connection.id);
      if (oldSessionId) {
        await importer.requestSync(connection.id, { trigger: "reauthorization" });
      }
      return c.redirect(bankPage(workspaceId, { connection: connection.id }));
    });
}
