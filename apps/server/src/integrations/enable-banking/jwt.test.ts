import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createApiToken } from "./jwt.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const credentials = {
  applicationId: "8f1c0e0a-0000-4000-8000-000000000000",
  privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

function decode(part: string) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

describe("createApiToken", () => {
  it("creates a verifiable RS256 token with the application id as kid", () => {
    const now = new Date("2026-11-13T12:00:00Z");
    const [header = "", payload = "", signature = ""] = createApiToken(credentials, {
      now,
    }).split(".");

    expect(decode(header)).toEqual({ typ: "JWT", alg: "RS256", kid: credentials.applicationId });
    expect(decode(payload)).toEqual({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: 1794571200,
      exp: 1794574800,
    });
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url");
    expect(valid).toBe(true);
  });

  it("refuses lifetimes Enable Banking would reject", () => {
    expect(() => createApiToken(credentials, { ttlSeconds: 86_401 })).toThrow(RangeError);
  });
});
