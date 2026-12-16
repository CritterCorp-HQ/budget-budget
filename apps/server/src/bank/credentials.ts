import { eq } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { bankProviderCredentials } from "../db/schema.ts";
import { EnableBankingClient } from "../integrations/enable-banking/client.ts";
import type { HealthchecksDeps } from "../integrations/healthchecks/healthchecks.ts";
import type { SecretBox } from "../lib/secret-box.ts";

/** What bank code needs besides the database: the key for stored secrets and an injectable fetch. */
export interface BankDeps {
  db: Database;
  secrets: SecretBox;
  /** Used for every call to Enable Banking; tests inject a fake. */
  fetch: typeof fetch;
  /** DNS, HTTP and deadline of Healthchecks pings (not `fetch`, see `integrations/healthchecks`). */
  healthchecks?: HealthchecksDeps | undefined;
}

/**
 * The Enable Banking client for a budget's stored application, or null when the budget has
 * none yet. Throws if the key can't be decrypted (APP_SECRET changed) — the user has to enter
 * the credentials again.
 */
export async function loadEnableBankingClient(
  { db, secrets, fetch }: BankDeps,
  workspaceId: string,
): Promise<EnableBankingClient | null> {
  const [row] = await db
    .select()
    .from(bankProviderCredentials)
    .where(eq(bankProviderCredentials.workspaceId, workspaceId));
  if (!row) return null;
  return new EnableBankingClient(
    { applicationId: row.applicationId, privateKeyPem: secrets.open(row.privateKeySealed) },
    { fetch },
  );
}
