/**
 * `/api/workspaces/:workspaceId/bank/credentials`: the budget's Enable Banking application
 * (docs/integrations/enable-banking.md#setup-flow-ui). Viewers see whether it is set up, only
 * owners change it. The private key is validated against the API, stored sealed and never returned.
 */
import { createPrivateKey } from "node:crypto";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import type { authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import { bankConnections, bankProviderCredentials } from "../db/schema.ts";
import { EnableBankingClient, EnableBankingError } from "../integrations/enable-banking/client.ts";
import type { ApplicationInfo } from "../integrations/enable-banking/types.ts";
import type { SecretBox } from "../lib/secret-box.ts";
import { jsonBody } from "../lib/validate.ts";

const putCredentials = z.object({
  applicationId: z.string().trim().min(1).max(200),
  privateKeyPem: z.string().trim().min(1).max(20_000),
});

function isRsaPrivateKey(pem: string) {
  try {
    return createPrivateKey(pem).asymmetricKeyType === "rsa";
  } catch {
    return false;
  }
}

/** Message from an Enable Banking error body (`{ message, error, … }`), if there is one. */
function apiMessage(error: EnableBankingError) {
  const body = error.body;
  if (body && typeof body === "object") {
    const { message, error: code } = body as { message?: unknown; error?: unknown };
    if (typeof message === "string") return message;
    if (typeof code === "string") return code;
  }
  return error.message;
}

export function bankCredentialsRoutes({
  db,
  appUrl,
  secrets,
  fetch,
  mw: { requireSession, requireWorkspaceRole },
}: {
  db: Database;
  appUrl: string;
  secrets: SecretBox;
  fetch: typeof globalThis.fetch;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const redirectUrl = `${appUrl.replace(/\/+$/, "")}/api/bank/callback`;

  return new Hono()
    .get(
      "/:workspaceId/bank/credentials",
      requireSession,
      requireWorkspaceRole("viewer"),
      async (c) => {
        const [row] = await db
          .select({
            applicationId: bankProviderCredentials.applicationId,
            createdAt: bankProviderCredentials.createdAt,
            updatedAt: bankProviderCredentials.updatedAt,
          })
          .from(bankProviderCredentials)
          .where(eq(bankProviderCredentials.workspaceId, c.get("workspace").id));
        return c.json({
          credentials: row
            ? {
                applicationId: row.applicationId,
                createdAt: row.createdAt.toISOString(),
                updatedAt: row.updatedAt.toISOString(),
              }
            : null,
          redirectUrl,
        });
      },
    )
    .put(
      "/:workspaceId/bank/credentials",
      requireSession,
      requireWorkspaceRole("owner"),
      jsonBody(putCredentials),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const { applicationId, privateKeyPem } = c.req.valid("json");
        if (!isRsaPrivateKey(privateKeyPem)) return c.json({ error: "invalid_key" as const }, 400);

        let info: ApplicationInfo;
        try {
          info = await new EnableBankingClient(
            { applicationId, privateKeyPem },
            { fetch },
          ).getApplication();
        } catch (error) {
          if (error instanceof EnableBankingError && error.status < 500) {
            return c.json(
              { error: "credentials_rejected" as const, message: apiMessage(error) },
              422,
            );
          }
          return c.json({ error: "provider_unreachable" as const, message: String(error) }, 502);
        }

        const privateKeySealed = secrets.seal(privateKeyPem);
        const [saved] = await db
          .insert(bankProviderCredentials)
          .values({ workspaceId, applicationId, privateKeySealed })
          .onConflictDoUpdate({
            target: bankProviderCredentials.workspaceId,
            set: { applicationId, privateKeySealed, updatedAt: new Date() },
          })
          .returning({
            applicationId: bankProviderCredentials.applicationId,
            createdAt: bankProviderCredentials.createdAt,
            updatedAt: bankProviderCredentials.updatedAt,
          });
        if (!saved) throw new Error("credentials upsert returned no row");

        const urls = Array.isArray(info.redirect_urls) ? info.redirect_urls : null;
        const warnings: ("redirect_url_missing" | "not_production" | "inactive")[] = [];
        if (urls && !urls.includes(redirectUrl)) warnings.push("redirect_url_missing");
        if (info.environment && info.environment !== "PRODUCTION") warnings.push("not_production");
        if (info.active === false) warnings.push("inactive");
        return c.json({
          credentials: {
            applicationId: saved.applicationId,
            createdAt: saved.createdAt.toISOString(),
            updatedAt: saved.updatedAt.toISOString(),
          },
          application: {
            name: info.name ?? null,
            environment: info.environment ?? null,
            active: info.active ?? null,
            redirectUrls: urls ?? [],
          },
          warnings,
        });
      },
    )
    .delete(
      "/:workspaceId/bank/credentials",
      requireSession,
      requireWorkspaceRole("owner"),
      async (c) => {
        const workspaceId = c.get("workspace").id;
        const [connection] = await db
          .select({ id: bankConnections.id })
          .from(bankConnections)
          .where(eq(bankConnections.workspaceId, workspaceId))
          .limit(1);
        if (connection) return c.json({ error: "has_connections" as const }, 409);
        await db
          .delete(bankProviderCredentials)
          .where(eq(bankProviderCredentials.workspaceId, workspaceId));
        return c.body(null, 204);
      },
    );
}
