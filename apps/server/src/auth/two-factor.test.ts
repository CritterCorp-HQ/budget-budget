import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sessions, twoFactors, users } from "../db/schema.ts";
import { createTestApp, createTestDatabase, type TestClient } from "../test/harness.ts";
import { disableTwoFactorByEmail } from "./two-factor-admin.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const PASSWORD = "correct horse battery";
const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;
const setup = () => createTestApp(database.db).client;

/** RFC 4648 base32 → bytes (the secret in the otpauth URI). */
function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const char of input.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 6238 TOTP (HMAC-SHA1, 30 s, 6 digits) — what authenticator apps compute. */
function totp(secretBase32: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const hmac = createHmac("sha1", base32Decode(secretBase32)).update(counter).digest();
  const offset = (hmac[hmac.length - 1] ?? 0) & 0xf;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

const wrongCode = (right: string) => (right === "000000" ? "000001" : "000000");
const secretOf = (uri: string) => new URL(uri).searchParams.get("secret") ?? "";

/** Signs up an owner, runs the whole enable flow and returns the secret and backup codes. */
async function signUpWithTwoFactor(client: () => TestClient, email = "owner@example.com") {
  const user = client();
  await user.signUp(email);
  const enabled = await json<{ totpURI: string; backupCodes: string[] }>(
    await user.post("/auth/two-factor/enable", { password: PASSWORD }),
  );
  const secret = secretOf(enabled.totpURI);
  const verified = await user.post("/auth/two-factor/verify-totp", { code: totp(secret) });
  expect(verified.status).toBe(200);
  return { user, secret, backupCodes: enabled.backupCodes };
}

describe("enabling", () => {
  it("needs the password and a valid code before it takes effect", async () => {
    const user = setup()();
    await user.signUp("owner@example.com");
    const bad = await user.post("/auth/two-factor/enable", { password: "wrong password" });
    expect(bad.status).toBe(400);

    const res = await user.post("/auth/two-factor/enable", { password: PASSWORD });
    expect(res.status).toBe(200);
    const { totpURI, backupCodes } = await json<{ totpURI: string; backupCodes: string[] }>(res);
    const uri = new URL(totpURI);
    expect(uri.protocol).toBe("otpauth:");
    expect(uri.searchParams.get("issuer")).toBe("Budget Budget");
    expect(backupCodes).toHaveLength(10);

    // Not active yet: still a plain password login.
    expect(await json(await user.get("/account/security"))).toMatchObject({
      twoFactorEnabled: false,
    });

    const secret = secretOf(totpURI);
    const wrong = await user.post("/auth/two-factor/verify-totp", {
      code: wrongCode(totp(secret)),
    });
    expect(wrong.status).toBe(401);
    expect(await json(await user.get("/account/security"))).toMatchObject({
      twoFactorEnabled: false,
    });

    const right = await user.post("/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(right.status).toBe(200);
    expect(await json(await user.get("/account/security"))).toEqual({
      twoFactorEnabled: true,
      backupCodesRemaining: 10,
    });
    // The active session stays usable.
    expect((await user.get("/me")).status).toBe(200);
  });

  it("stores neither the secret nor the backup codes in plain text", async () => {
    const { secret, backupCodes } = await signUpWithTwoFactor(setup());
    const [row] = await database.db.select().from(twoFactors);
    expect(row?.verified).toBe(true);
    expect(row?.secret).not.toContain(secret);
    for (const code of backupCodes) expect(row?.backupCodes).not.toContain(code);
  });

  it("works for members, not only the owner", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const budget = await json<{ id: string }>(await owner.post("/budgets", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/budgets/${budget.id}/invitations`, {}),
    );
    const member = client();
    await member.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: "Gerd",
      email: "gerd@example.com",
      password: PASSWORD,
    });
    const enabled = await json<{ totpURI: string }>(
      await member.post("/auth/two-factor/enable", { password: PASSWORD }),
    );
    const verified = await member.post("/auth/two-factor/verify-totp", {
      code: totp(secretOf(enabled.totpURI)),
    });
    expect(verified.status).toBe(200);
    expect(await json(await member.get("/account/security"))).toMatchObject({
      twoFactorEnabled: true,
    });
  });

  it("requires a session", async () => {
    const client = setup();
    await client().signUp("owner@example.com");
    const enable = await client().post("/auth/two-factor/enable", { password: PASSWORD });
    expect(enable.status).toBe(401);
    expect((await client().get("/account/security")).status).toBe(401);
  });
});

describe("signing in with two-factor authentication", () => {
  it("gives no session after the password alone", async () => {
    const client = setup();
    const { secret } = await signUpWithTwoFactor(client);

    const browser = client();
    const res = await browser.signIn("owner@example.com");
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ["totp"] });
    // Half-authenticated is not authenticated, for any route.
    expect((await browser.get("/me")).status).toBe(401);
    expect((await browser.get("/account/security")).status).toBe(401);
    expect((await browser.get("/budgets")).status).toBe(401);
    expect((await browser.post("/budgets", { name: "x" })).status).toBe(401);
    expect(await database.db.select().from(sessions)).toHaveLength(1); // only the setup session

    // A wrong code does not help, the right one completes the login.
    const wrong = await browser.post("/auth/two-factor/verify-totp", {
      code: wrongCode(totp(secret)),
    });
    expect(wrong.status).toBe(401);
    expect((await browser.get("/me")).status).toBe(401);
    const right = await browser.post("/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(right.status).toBe(200);
    expect(await json(await browser.get("/me"))).toMatchObject({
      user: { email: "owner@example.com", twoFactorEnabled: true },
    });
  });

  it("does not accept a verification without a password step first", async () => {
    const client = setup();
    const { secret } = await signUpWithTwoFactor(client);
    const res = await client().post("/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(res.status).toBe(401);
  });

  it("accepts a backup code once", async () => {
    const client = setup();
    const { backupCodes } = await signUpWithTwoFactor(client);
    const [first = "", second = ""] = backupCodes;

    const browser = client();
    await browser.signIn("owner@example.com");
    const used = await browser.post("/auth/two-factor/verify-backup-code", { code: first });
    expect(used.status).toBe(200);
    expect((await browser.get("/me")).status).toBe(200);
    expect(await json(await browser.get("/account/security"))).toMatchObject({
      backupCodesRemaining: 9,
    });

    const again = client();
    await again.signIn("owner@example.com");
    const reused = await again.post("/auth/two-factor/verify-backup-code", { code: first });
    expect(reused.status).toBe(401);
    const other = await again.post("/auth/two-factor/verify-backup-code", { code: second });
    expect(other.status).toBe(200);
  });

  it("gives up on a challenge after too many wrong codes", async () => {
    const client = setup();
    const { secret } = await signUpWithTwoFactor(client);
    const browser = client();
    await browser.signIn("owner@example.com");
    const bad = wrongCode(totp(secret));
    for (let i = 0; i < 5; i++) {
      expect((await browser.post("/auth/two-factor/verify-totp", { code: bad })).status).toBe(401);
    }
    // The challenge is spent: even the right code no longer works without a new password step.
    const late = await browser.post("/auth/two-factor/verify-totp", { code: totp(secret) });
    expect(late.status).not.toBe(200);
    expect((await browser.get("/me")).status).toBe(401);
  });

  it("can trust the device, so the next login skips the second factor", async () => {
    const client = setup();
    const { secret } = await signUpWithTwoFactor(client);

    const browser = client();
    await browser.signIn("owner@example.com");
    const trusted = await browser.post("/auth/two-factor/verify-totp", {
      code: totp(secret),
      trustDevice: true,
    });
    expect(trusted.status).toBe(200);
    await browser.post("/auth/sign-out");
    expect((await browser.get("/me")).status).toBe(401);

    expect(await json(await browser.signIn("owner@example.com"))).not.toHaveProperty(
      "twoFactorRedirect",
    );
    expect((await browser.get("/me")).status).toBe(200);

    // Another browser still has to pass it.
    expect(await json(await client().signIn("owner@example.com"))).toMatchObject({
      twoFactorRedirect: true,
    });
  });

  it("does not skip the second factor on a device that was not trusted", async () => {
    const client = setup();
    const { secret } = await signUpWithTwoFactor(client);
    const browser = client();
    await browser.signIn("owner@example.com");
    await browser.post("/auth/two-factor/verify-totp", { code: totp(secret) });
    await browser.post("/auth/sign-out");
    expect(await json(await browser.signIn("owner@example.com"))).toMatchObject({
      twoFactorRedirect: true,
    });
  });

  it("leaves other users on a plain password login", async () => {
    const client = setup();
    const owner = client();
    await owner.signUp("owner@example.com");
    const budget = await json<{ id: string }>(await owner.post("/budgets", { name: "Home" }));
    const invite = await json<{ url: string }>(
      await owner.post(`/budgets/${budget.id}/invitations`, {}),
    );
    await client().post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: "Gerd",
      email: "gerd@example.com",
      password: PASSWORD,
    });
    const enable = await owner.post("/auth/two-factor/enable", { password: PASSWORD });
    const { totpURI } = await json<{ totpURI: string }>(enable);
    await owner.post("/auth/two-factor/verify-totp", { code: totp(secretOf(totpURI)) });

    const gerd = client();
    expect(await json(await gerd.signIn("gerd@example.com"))).not.toHaveProperty(
      "twoFactorRedirect",
    );
    expect((await gerd.get("/me")).status).toBe(200);
  });
});

describe("rate limiting", () => {
  it("throttles the verification endpoints when the limiter is on (as in production)", async () => {
    const client = createTestApp(database.db, { rateLimit: { enabled: true } }).client;
    const { secret } = await signUpWithTwoFactor(client);
    const browser = client();
    await browser.signIn("owner@example.com");
    const bad = wrongCode(totp(secret));
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await browser.post("/auth/two-factor/verify-totp", { code: bad })).status);
    }
    expect(statuses).toContain(429);
  });
});

describe("regenerating backup codes and disabling", () => {
  it("replaces the backup codes and needs the password", async () => {
    const { user, backupCodes } = await signUpWithTwoFactor(setup());
    const bad = await user.post("/auth/two-factor/generate-backup-codes", {
      password: "nope nope",
    });
    expect(bad.status).toBe(400);
    const res = await user.post("/auth/two-factor/generate-backup-codes", { password: PASSWORD });
    expect(res.status).toBe(200);
    const fresh = (await json<{ backupCodes: string[] }>(res)).backupCodes;
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(backupCodes[0]);
  });

  it("turns the second factor off with the password", async () => {
    const client = setup();
    const { user } = await signUpWithTwoFactor(client);

    const bad = await user.post("/auth/two-factor/disable", { password: "wrong wrong" });
    expect(bad.status).toBe(400);
    const res = await user.post("/auth/two-factor/disable", { password: PASSWORD });
    expect(res.status).toBe(200);
    expect(await json(await user.get("/account/security"))).toEqual({
      twoFactorEnabled: false,
      backupCodesRemaining: 0,
    });
    expect(await database.db.select().from(twoFactors)).toHaveLength(0);

    const browser = client();
    expect(await json(await browser.signIn("owner@example.com"))).not.toHaveProperty(
      "twoFactorRedirect",
    );
    expect((await browser.get("/me")).status).toBe(200);
  });
});

describe("operator recovery", () => {
  it("disables the second factor and signs the user out everywhere", async () => {
    const client = setup();
    const { user } = await signUpWithTwoFactor(client);

    expect(await disableTwoFactorByEmail(database.db, "Owner@Example.com")).toBe(true);

    expect(await database.db.select().from(twoFactors)).toHaveLength(0);
    const [row] = await database.db
      .select()
      .from(users)
      .where(eq(users.email, "owner@example.com"));
    expect(row?.twoFactorEnabled).toBe(false);
    expect((await user.get("/me")).status).toBe(401);
    const browser = client();
    await browser.signIn("owner@example.com");
    expect((await browser.get("/me")).status).toBe(200);
  });

  it("reports an unknown email", async () => {
    expect(await disableTwoFactorByEmail(database.db, "nobody@example.com")).toBe(false);
  });
});
