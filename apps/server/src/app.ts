import { MAX_USER_NAME_LENGTH, SINGLE_PERSON_MODE } from "@budget-budget/core";
import { CHANNELS, type UpdaterStatus } from "@budget-budget/updater";
import { serveStatic } from "@hono/node-server/serve-static";
import { APIError } from "better-auth/api";
import { count, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import { accountRoutes } from "./accounts/routes.ts";
import type { Auth } from "./auth/auth.ts";
import { acceptInvitation, findOpenInvitation } from "./auth/invitations.ts";
import { authMiddleware, type SessionEnv } from "./auth/middleware.ts";
import { apiTokenRoutes, sessionRoutes, userAdminRoutes } from "./auth/routes.ts";
import { bankConnectionRoutes } from "./bank/connections-routes.ts";
import { bankCredentialsRoutes } from "./bank/credentials-routes.ts";
import { bankDetailsRoutes } from "./bank/details-routes.ts";
import { createInProcessImporter, type Importer } from "./bank/importer.ts";
import { syncRoutes } from "./bank/sync-routes.ts";
import { budgetMonthRoutes } from "./budget-months/routes.ts";
import { budgetSettingsRoutes } from "./budget-settings/routes.ts";
import { categoryRoutes } from "./categories/routes.ts";
import type { Database } from "./db/client.ts";
import { users, workspaceMembers, workspaces } from "./db/schema.ts";
import { inflationRoutes } from "./inflation/routes.ts";
import { disabledInflationRunner, type InflationRunner } from "./inflation/runner.ts";
import type { HealthchecksDeps } from "./integrations/healthchecks/healthchecks.ts";
import { investmentRoutes } from "./investments/routes.ts";
import { clientIpMiddleware, type TrustedProxies, trustedProxies } from "./lib/client-ip.ts";
import { localToday, type Today } from "./lib/clock.ts";
import { type CsrfLog, csrfMiddleware } from "./lib/csrf.ts";
import type { SecretBox } from "./lib/secret-box.ts";
import { jsonBody } from "./lib/validate.ts";
import { loanRoutes } from "./loans/routes.ts";
import { mcpHandler } from "./mcp/endpoint.ts";
import { reportRoutes } from "./reports/routes.ts";
import { ruleApplyRoutes } from "./rules/apply-routes.ts";
import { ruleRoutes } from "./rules/routes.ts";
import { scheduledTransactionRoutes } from "./scheduled/routes.ts";
import { healthcheckAllowlistRoutes } from "./system/healthchecks-allowlist.ts";
import { type UpdaterClient, UpdaterError } from "./system/updater-client.ts";
import { tagRoutes } from "./tags/routes.ts";
import { targetRoutes } from "./targets/routes.ts";
import { transactionRoutes } from "./transactions/routes.ts";
import { ensureOwnWorkspace } from "./workspaces/create.ts";
import { workspaceRoutes } from "./workspaces/routes.ts";
import { ynabRoutes } from "./ynab/routes.ts";

export interface AppDeps {
  db: Database;
  auth: Auth;
  /** Public URL (`APP_URL`), used for invitation links. */
  appUrl: string;
  version: string;
  webDist?: string | undefined;
  updater?: UpdaterClient | undefined;
  /** Encrypts stored credentials (key derived from APP_SECRET). */
  secrets: SecretBox;
  /** For outgoing calls to Enable Banking and Healthchecks; tests inject a fake. */
  fetch: typeof fetch;
  /** DNS, HTTP and deadline of Healthchecks pings; tests inject fakes. Default: the real thing. */
  healthchecks?: HealthchecksDeps | undefined;
  /** Runs and schedules bank syncs; defaults to syncing in-process without a scheduler. */
  importer?: Importer | undefined;
  /** Today's date in the container's time zone; tests pin it. */
  today?: Today | undefined;
  /** Reverse proxies whose `X-Forwarded-For` is believed (`TRUSTED_PROXIES`); default none. */
  proxies?: TrustedProxies | undefined;
  /** Where rejected cross-origin requests are reported (once per distinct origin). */
  log?: CsrfLog | undefined;
  /**
   * Single-person mode (docs/platform.md#single-person-mode); default `SINGLE_PERSON_MODE` from
   * `@budget-budget/core`. Tests choose it per app.
   */
  singlePerson?: boolean | undefined;
  /** Fetches the price indexes; default: not at all. */
  inflation?: InflationRunner | undefined;
}

const signUpViaInvitation = z.object({
  name: z.string().trim().min(1).max(MAX_USER_NAME_LENGTH),
  email: z.email(),
  password: z.string().min(8).max(128),
});

export function createApi({
  db,
  auth,
  appUrl,
  version,
  log,
  updater,
  secrets,
  fetch,
  importer,
  healthchecks,
  today = localToday,
  inflation = disabledInflationRunner,
  proxies = trustedProxies([]),
  singlePerson = SINGLE_PERSON_MODE,
}: AppDeps) {
  const bankImporter =
    importer ?? createInProcessImporter({ db, secrets, fetch, appUrl, today, healthchecks });
  const mw = authMiddleware({ auth, db });
  const { requireSession, requireInstanceOwner } = mw;

  /** Runs an updater call and folds "not configured" and "unreachable" into the response. */
  async function updaterInfo(call: (client: UpdaterClient) => Promise<UpdaterStatus>) {
    if (!updater) return { kind: "unconfigured" as const };
    try {
      return { kind: "ok" as const, status: await call(updater) };
    } catch (error) {
      if (error instanceof UpdaterError && error.status === 409) {
        // Another check or update is running; show its progress instead.
        return updaterInfo((u) => u.status());
      }
      log?.warn({ error }, "Updater unreachable");
      return { kind: "unreachable" as const };
    }
  }

  const admin = new Hono<SessionEnv>()
    .use("*", requireSession, requireInstanceOwner)
    .route("/users", userAdminRoutes({ db }))
    .get("/system", async (c) => c.json({ version, updater: await updaterInfo((u) => u.status()) }))
    .post("/system/check", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.check()) }),
    )
    .post("/system/update", async (c) =>
      c.json({ version, updater: await updaterInfo((u) => u.update()) }),
    )
    .post("/system/channel", jsonBody(z.object({ channel: z.enum(CHANNELS) })), async (c) => {
      const { channel } = c.req.valid("json");
      return c.json({ version, updater: await updaterInfo((u) => u.setChannel(channel)) });
    })
    // Which local hosts and networks Healthchecks ping URLs may point to (SSRF protection).
    .route("/healthchecks/allowlist", healthcheckAllowlistRoutes({ db }));

  return (
    new Hono()
      // First, so better-auth and the routes only ever see the resolved client IP.
      .use("*", clientIpMiddleware(proxies))
      .get("/health", async (c) => {
        try {
          await db.execute(sql`select 1`);
          return c.json({ status: "ok" as const });
        } catch {
          return c.json({ status: "degraded" as const }, 503);
        }
      })
      // better-auth: /api/auth/sign-in/email, /sign-out, /get-session, …
      // (sign-up is gated in auth/auth.ts)
      .on(["GET", "POST"], "/auth/*", (c) => auth.handler(c.req.raw))
      // Public: lets the web app show the first-run setup instead of the login.
      .get("/setup", async (c) => {
        const [row] = await db.select({ n: count() }).from(users);
        return c.json({ needed: (row?.n ?? 0) === 0 });
      })
      // Public: what an invitation link is for, so the page can greet before anyone logs in.
      // In single-person mode nobody joins: links left from before answer like unknown ones.
      .get("/invitations/:token", async (c) => {
        if (singlePerson) return c.json({ error: "not_found" as const }, 404);
        const open = await findOpenInvitation(db, c.req.param("token"));
        if (!open) return c.json({ error: "not_found" as const }, 404);
        return c.json({
          workspaceName: open.workspaceName,
          role: open.role,
          email: open.email,
          inviterName: open.inviterName,
          expiresAt: open.expiresAt,
        });
      })
      // Public: the only way to create an account once the instance has its owner.
      .post(
        "/invitations/:token/sign-up",
        async (c, next) => {
          const token = c.req.param("token");
          if (singlePerson || !(await findOpenInvitation(db, token)))
            return c.json({ error: "not_found" as const }, 404);
          await next();
        },
        jsonBody(signUpViaInvitation),
        async (c) => {
          const token = c.req.param("token");
          const body = c.req.valid("json");
          try {
            const { headers, workspaceId } = await auth.signUpInvited(
              token,
              body,
              c.req.raw.headers,
            );
            const res = c.json({ workspaceId }, 201);
            for (const cookie of headers.getSetCookie()) res.headers.append("set-cookie", cookie);
            return res;
          } catch (error) {
            if (error instanceof APIError) {
              return c.json(
                { error: error.body?.code ?? "sign_up_failed" },
                error.statusCode as 400 | 403 | 409 | 422,
              );
            }
            throw error;
          }
        },
      )
      // Logged-in users join a workspace through an invitation.
      .post("/invitations/:token/accept", requireSession, async (c) => {
        if (singlePerson) return c.json({ error: "invalid" as const }, 404);
        const result = await acceptInvitation(db, c.get("user"), c.req.param("token"));
        if (!result.ok) {
          return c.json({ error: result.reason }, result.reason === "invalid" ? 404 : 403);
        }
        return c.json({ workspaceId: result.workspaceId });
      })
      .get("/me", requireSession, async (c) => {
        const user = c.get("user");
        // Single-person mode: the account's workspace is created the first time the app asks.
        if (singlePerson) await ensureOwnWorkspace(db, user.id);
        const memberships = await db
          .select({
            id: workspaces.id,
            name: workspaces.name,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          .where(eq(workspaceMembers.userId, user.id))
          .orderBy(workspaces.createdAt);
        return c.json({ user, workspaces: memberships, singlePerson });
      })
      // Security state of the signed-in user. Enabling, verifying and disabling 2FA go through
      // better-auth (`/api/auth/two-factor/*`, ADR 0021).
      .get("/account/security", requireSession, async (c) => {
        const user = c.get("user");
        let backupCodesRemaining = 0;
        if (user.twoFactorEnabled) {
          // Only the number leaves the server, never the codes.
          const stored = await auth.api
            .viewBackupCodes({ body: { userId: user.id } })
            .catch(() => null);
          backupCodesRemaining = stored?.backupCodes.length ?? 0;
        }
        return c.json({ twoFactorEnabled: user.twoFactorEnabled, backupCodesRemaining });
      })
      // Display name: several users may share one; sign-in runs through the email address.
      .patch(
        "/account/profile",
        requireSession,
        jsonBody(z.object({ name: z.string().trim().min(1).max(MAX_USER_NAME_LENGTH) })),
        async (c) => {
          const { name } = c.req.valid("json");
          await db
            .update(users)
            .set({ name })
            .where(eq(users.id, c.get("user").id));
          return c.json({ name });
        },
      )
      // The user's own sessions (ADR 0024).
      .route("/account/sessions", sessionRoutes({ db, requireSession }))
      // Personal API tokens (ADR 0027).
      .route("/account/tokens", apiTokenRoutes({ db, requireSession }))
      .route("/admin", admin)
      .route("/workspaces", workspaceRoutes({ db, appUrl, singlePerson, mw }))
      .route("/workspaces", budgetSettingsRoutes({ db, mw, inflation, today }))
      .route("/workspaces", inflationRoutes({ db, mw, inflation, today }))
      .route("/workspaces", categoryRoutes({ db, mw }))
      .route("/workspaces", budgetMonthRoutes({ db, mw }))
      .route("/workspaces", targetRoutes({ db, mw }))
      .route("/workspaces", reportRoutes({ db, mw, today }))
      .route("/workspaces", accountRoutes({ db, mw, today }))
      .route("/workspaces", loanRoutes({ db, mw, today }))
      .route("/workspaces", investmentRoutes({ db, mw, today, inflation }))
      .route("/workspaces", transactionRoutes({ db, mw }))
      .route("/workspaces", tagRoutes({ db, mw }))
      .route("/workspaces", scheduledTransactionRoutes({ db, mw, today }))
      .route("/workspaces", bankDetailsRoutes({ db, mw }))
      .route("/workspaces", bankCredentialsRoutes({ log, db, appUrl, secrets, fetch, mw }))
      .route("/workspaces", ruleRoutes({ db, mw }))
      .route("/workspaces", ruleApplyRoutes({ db, mw }))
      // Full paths inside: /workspaces/:workspaceId/bank/connections… and /bank/callback.
      .route(
        "/",
        bankConnectionRoutes({
          log,
          db,
          appUrl,
          secrets,
          fetch,
          importer: bankImporter,
          healthchecks,
          mw,
        }),
      )
      .route("/workspaces", syncRoutes({ db, importer: bankImporter, mw }))
      .route("/ynab", ynabRoutes({ db, fetch, today, mw }))
  );
}

export function createApp(deps: AppDeps) {
  // Every request body is bounded before anything parses it, better-auth's included. Check
  // smaller limits first: Hono reads chunked bodies up to the first limit. A route that needs
  // more (an upload) registers its own, larger `limit` before the general one.
  const limit = (maxSize: number) =>
    bodyLimit({ maxSize, onError: (c) => c.json({ error: "payload_too_large" }, 413) });
  const publicLimit = limit(64 * 1024);
  const generalLimit = limit(1024 * 1024);
  const app = new Hono()
    .use(
      "*",
      secureHeaders({
        strictTransportSecurity: false,
        xFrameOptions: "DENY",
        referrerPolicy: "same-origin",
        // An app that needs one of these (a barcode scanner: camera) allows it with `["self"]`.
        permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
        contentSecurityPolicy: {
          defaultSrc: ["'self'"],
          baseUri: ["'none'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
          imgSrc: ["'self'", "data:", "https://enablebanking.com"],
          // Mantine injects style elements and component style attributes.
          styleSrc: ["'self'", "'unsafe-inline'"],
        },
      }),
    )
    .use("/api/auth/*", publicLimit)
    .use("/api/invitations/*", publicLimit)
    .use("/api/ynab/*", limit(16 * 1024))
    .use("/api/*", generalLimit)
    .use("/mcp", generalLimit)
    // Before everything under /api, better-auth's routes included (ADR 0026).
    .use("/api/*", csrfMiddleware({ appUrl: deps.appUrl, log: deps.log }))
    .route("/api", createApi(deps))
    .all("/api/*", (c) => c.json({ error: "not_found" }, 404));

  // MCP for AI assistants (BB-1): its own bearer-token auth, outside the cookie/CSRF world of /api.
  app.all(
    "/mcp",
    mcpHandler({
      db: deps.db,
      version: deps.version,
      dispatch: (request, env) => app.fetch(request, env),
    }),
  );

  if (deps.webDist) {
    const root = deps.webDist;
    app.use("/*", serveStatic({ root }));
    // Client-side routing: everything that isn't a file or API call gets the SPA shell.
    app.get("*", serveStatic({ root, path: "index.html" }));
  }

  return app;
}
