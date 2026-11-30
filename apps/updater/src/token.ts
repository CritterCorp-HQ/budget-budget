import { createHmac } from "node:crypto";

/**
 * App and updater both know APP_SECRET; the bearer token for the updater API is
 * derived from it, so there is nothing extra to configure.
 */
export function deriveUpdaterToken(appSecret: string): string {
  return createHmac("sha256", appSecret).update("budget-budget/updater/v1").digest("base64url");
}
