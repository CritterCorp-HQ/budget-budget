import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bankConnections, bankProviderCredentials } from "../db/schema.ts";
import { APP_URL, createTestApp, createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";
import { loadEnableBankingClient } from "./credentials.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const privateKeyPem = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const REDIRECT = `${APP_URL}/api/bank/callback`;

interface Call {
  url: string;
  authorization: string | null;
}

/** A world whose members talk to an app with a fake Enable Banking. */
async function setup(respond: (call: Call) => Response) {
  const w = await createWorld(database);
  const calls: Call[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const call = {
      url: String(input),
      authorization: new Headers(init?.headers).get("authorization"),
    };
    calls.push(call);
    return respond(call);
  };
  const app = createTestApp(database.db, { fetch: fakeFetch });
  const as = async (email: string) => {
    const client = app.client();
    expect((await client.signIn(email)).status).toBe(200);
    return client;
  };
  return {
    w,
    app,
    calls,
    owner: await as("owner@example.com"),
    editor: await as("editor@example.com"),
    viewer: await as("viewer@example.com"),
  };
}

const application = (over: Record<string, unknown> = {}) =>
  Response.json({
    name: "Budget",
    kid: "app-1",
    environment: "PRODUCTION",
    redirect_urls: [REDIRECT],
    active: true,
    ...over,
  });

const url = (w: World) => `/workspaces/${w.home}/bank/credentials`;
const body = { applicationId: "app-1", privateKeyPem };

describe("bank credentials", () => {
  it("reports no credentials and the redirect URL", async () => {
    const s = await setup(() => application());
    const res = await s.viewer.get(url(s.w));
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ credentials: null, redirectUrl: REDIRECT });
  });

  it("validates against GET /application with a signed token and stores the key sealed", async () => {
    const s = await setup(() => application());
    const res = await s.owner.request("PUT", url(s.w), body);
    expect(res.status).toBe(200);
    const out = await json<{ warnings: string[]; application: { name: string } }>(res);
    expect(out.warnings).toEqual([]);
    expect(out.application.name).toBe("Budget");

    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.url).toBe("https://api.enablebanking.com/application");
    const jwt = s.calls[0]?.authorization?.replace("Bearer ", "") ?? "";
    const header = JSON.parse(Buffer.from(jwt.split(".")[0] ?? "", "base64url").toString());
    expect(header).toMatchObject({ alg: "RS256", kid: "app-1" });

    const [row] = await database.db.select().from(bankProviderCredentials);
    expect(row?.privateKeySealed).not.toContain("PRIVATE KEY");
    expect(s.app.secrets.open(row?.privateKeySealed ?? "")).toBe(privateKeyPem.trim());
    const client = await loadEnableBankingClient(
      { db: database.db, secrets: s.app.secrets, fetch: async () => application() },
      s.w.home,
    );
    expect(client).not.toBeNull();
    expect((await client?.getApplication())?.name).toBe("Budget");

    // Viewers see the status but never the key.
    const status = await json(await s.viewer.get(url(s.w)));
    expect(status).toMatchObject({ credentials: { applicationId: "app-1" } });
    expect(JSON.stringify(status)).not.toContain("PRIVATE");
  });

  it("replaces the existing credentials", async () => {
    const s = await setup(() => application());
    await s.owner.request("PUT", url(s.w), body);
    expect(
      (await s.owner.request("PUT", url(s.w), { ...body, applicationId: "app-2" })).status,
    ).toBe(200);
    const rows = await database.db.select().from(bankProviderCredentials);
    expect(rows.map((r) => r.applicationId)).toEqual(["app-2"]);
  });

  it("warns about a missing redirect URL, sandbox and inactive applications", async () => {
    const s = await setup(() =>
      application({ redirect_urls: ["https://other"], environment: "SANDBOX", active: false }),
    );
    const res = await s.owner.request("PUT", url(s.w), body);
    expect(res.status).toBe(200);
    expect((await json<{ warnings: string[] }>(res)).warnings.sort()).toEqual([
      "inactive",
      "not_production",
      "redirect_url_missing",
    ]);
  });

  it("only lets owners change credentials", async () => {
    const s = await setup(() => application());
    expect((await s.editor.request("PUT", url(s.w), body)).status).toBe(403);
    expect((await s.viewer.request("PUT", url(s.w), body)).status).toBe(403);
    expect((await s.editor.delete(url(s.w))).status).toBe(403);
    expect(s.calls).toHaveLength(0);
  });

  it("rejects text that is not an RSA private key", async () => {
    const s = await setup(() => application());
    const res = await s.owner.request("PUT", url(s.w), { ...body, privateKeyPem: "nope" });
    expect(res.status).toBe(400);
    expect(await json(res)).toEqual({ error: "invalid_key" });
    expect(s.calls).toHaveLength(0);
  });

  it("answers 422 with the API's message when the credentials are rejected", async () => {
    const s = await setup(() => Response.json({ message: "Invalid signature" }, { status: 401 }));
    const res = await s.owner.request("PUT", url(s.w), body);
    expect(res.status).toBe(422);
    expect(await json(res)).toEqual({
      error: "credentials_rejected",
      message: "Invalid signature",
    });
    expect(await database.db.select().from(bankProviderCredentials)).toHaveLength(0);
  });

  it("answers 502 when Enable Banking fails or can't be reached", async () => {
    const down = await setup(() => new Response("bad gateway", { status: 502 }));
    expect((await down.owner.request("PUT", url(down.w), body)).status).toBe(502);
  });

  it("answers 502 on network errors", async () => {
    const s = await setup(() => {
      throw new TypeError("fetch failed");
    });
    expect((await s.owner.request("PUT", url(s.w), body)).status).toBe(502);
  });

  it("removes credentials unless connections use them", async () => {
    const s = await setup(() => application());
    await s.owner.request("PUT", url(s.w), body);
    const [row] = await database.db.select().from(bankProviderCredentials);
    await database.db.insert(bankConnections).values({
      workspaceId: s.w.home,
      credentialsId: row?.id ?? "",
      aspspName: "Bank",
      aspspCountry: "DE",
    });
    const blocked = await s.owner.delete(url(s.w));
    expect(blocked.status).toBe(409);
    expect(await json(blocked)).toEqual({ error: "has_connections" });

    await database.db.delete(bankConnections);
    expect((await s.owner.delete(url(s.w))).status).toBe(204);
    expect(await database.db.select().from(bankProviderCredentials)).toHaveLength(0);
  });

  it("hides other workspaces from non-members", async () => {
    const s = await setup(() => application());
    const outsider = s.app.client();
    await outsider.signIn("outsider@example.com");
    expect((await outsider.get(url(s.w))).status).toBe(404);
  });
});
