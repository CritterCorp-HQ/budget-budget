import { createPrivateKey, createSign, type KeyObject } from "node:crypto";

/** Enable Banking rejects tokens that live longer than 24 hours. */
const MAX_TTL_SECONDS = 86_400;

export interface ApplicationCredentials {
  /** Application ID from the Enable Banking control panel; sent as JWT `kid`. */
  applicationId: string;
  /** PEM-encoded RSA private key generated when registering the application. */
  privateKeyPem: string;
}

/**
 * Creates the RS256 JWT that authenticates every Enable Banking API request.
 * See https://enablebanking.com/docs/api/reference/#authentication
 */
export function createApiToken(
  credentials: ApplicationCredentials,
  { now = new Date(), ttlSeconds = 3600 }: { now?: Date; ttlSeconds?: number } = {},
): string {
  if (ttlSeconds <= 0 || ttlSeconds > MAX_TTL_SECONDS) {
    throw new RangeError(`ttlSeconds must be within (0, ${MAX_TTL_SECONDS}]`);
  }
  const key: KeyObject = createPrivateKey(credentials.privateKeyPem);
  const iat = Math.floor(now.getTime() / 1000);
  const header = { typ: "JWT", alg: "RS256", kid: credentials.applicationId };
  const payload = {
    iss: "enablebanking.com",
    aud: "api.enablebanking.com",
    iat,
    exp: iat + ttlSeconds,
  };
  const signingInput = `${base64url(header)}.${base64url(payload)}`;
  const signature = createSign("RSA-SHA256").update(signingInput).sign(key, "base64url");
  return `${signingInput}.${signature}`;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}
