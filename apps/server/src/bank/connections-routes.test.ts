import { generateKeyPairSync } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bankAccounts, bankConnections, importRuns } from "../db/schema.ts";
import { APP_URL, createTestApp, createTestDatabase, resolvingTransport } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const privateKeyPem = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

interface Call {
  method: string;
  url: URL;
  body: unknown;
}

interface Bank {
  /** Accounts the next POST /sessions returns. */
  accounts: { uid: string; iban: string; name?: string }[];
  sessionCounter: number;
  validUntil: string;
  pingStatus: number;
  /** Pings that reached the (fake) transport. */
  pings: { url: URL; method: string; body: string | undefined }[];
  /** What the fake resolver answers for any host name. */
  dns: { address: string; family: 4 | 6 }[];
  deleteFails: boolean;
}

async function setup() {
  const w = await createWorld(database);
  const calls: Call[] = [];
  const bank: Bank = {
    accounts: [
      { uid: "uid-1", iban: "DE001", name: "Giro" },
      { uid: "uid-2", iban: "DE002", name: "Tagesgeld" },
    ],
    sessionCounter: 0,
    validUntil: new Date(Date.now() + 90 * 86_400_000).toISOString(),
    pingStatus: 200,
    pings: [],
    dns: [{ address: "93.184.216.34", family: 4 }],
    deleteFails: false,
  };
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const text = typeof init?.body === "string" ? init.body : undefined;
    const call = {
      method: init?.method ?? "GET",
      url,
      body: text ? JSON.parse(text) : text,
    };
    calls.push(call);
    const route = `${call.method} ${url.pathname}`;
    if (route === "GET /aspsps") {
      return Response.json({
        aspsps: [
          {
            name: "Sparkasse",
            country: "DE",
            logo: "https://logo/s.png",
            maximum_consent_validity: 180 * 86_400,
          },
          { name: "Short Bank", country: "DE", maximum_consent_validity: 30 * 86_400 },
        ],
      });
    }
    if (route === "POST /auth")
      return Response.json({ url: "https://bank.example/auth", authorization_id: "a" });
    if (route === "POST /sessions") {
      bank.sessionCounter += 1;
      return Response.json({
        session_id: `session-${bank.sessionCounter}`,
        accounts: bank.accounts.map((a) => ({
          uid: a.uid,
          account_id: { iban: a.iban },
          name: a.name,
          currency: "EUR",
        })),
        aspsp: { name: "Sparkasse", country: "DE" },
        psu_type: "personal",
        access: { valid_until: bank.validUntil },
      });
    }
    if (call.method === "DELETE" && url.pathname.startsWith("/sessions/")) {
      return bank.deleteFails
        ? Response.json({ error: "gone" }, { status: 404 })
        : Response.json({ message: "OK" });
    }
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
  const app = createTestApp(database.db, {
    fetch: fakeFetch,
    healthchecks: {
      resolve: async () => bank.dns,
      transport: resolvingTransport(async ({ url, body }) => {
        bank.pings.push({ url, method: "POST", body });
        return { status: bank.pingStatus };
      }),
      timeoutMs: 40,
    },
  });
  const as = async (email: string) => {
    const client = app.client();
    expect((await client.signIn(email)).status).toBe(200);
    return client;
  };
  const s = {
    w,
    app,
    calls,
    bank,
    owner: await as("owner@example.com"),
    editor: await as("editor@example.com"),
    viewer: await as("viewer@example.com"),
    outsider: await as("outsider@example.com"),
    base: `/workspaces/${w.home}/bank`,
  };
  // Credentials: set directly through the API (validated by the fake's /application).
  const origFetch = fakeFetch;
  void origFetch;
  await database.client.query(
    "insert into bank_provider_credentials (workspace_id, application_id, private_key_sealed) values ($1, 'app-1', $2)",
    [w.home, app.secrets.seal(privateKeyPem)],
  );
  return s;
}
type Setup = Awaited<ReturnType<typeof setup>>;

interface BankAccountJson {
  id: string;
  remoteUid: string;
  iban: string | null;
  accountId: string | null;
  accountName: string | null;
  importFrom: string | null;
  suggestedImportFrom: string | null;
  vanishedAt: string | null;
}
interface ConnectionJson {
  id: string;
  status: string;
  validUntil: string | null;
  daysRemaining: number | null;
  syncSchedule: string;
  healthcheckUrl: string | null;
  healthcheckConfigured: boolean;
  bankAccounts: BankAccountJson[];
}
const list = async (s: Setup) =>
  (await json<{ connections: ConnectionJson[] }>(await s.owner.get(`${s.base}/connections`)))
    .connections;

/** Starts linking and completes the callback; returns the connection id. */
async function link(s: Setup) {
  const res = await s.editor.post(`${s.base}/connections`, {
    aspspName: "Sparkasse",
    aspspCountry: "DE",
  });
  expect(res.status).toBe(201);
  const { connectionId } = await json<{ connectionId: string }>(res);
  await callback(s, s.editor, connectionId);
  return connectionId;
}

async function stateOf(connectionId: string) {
  const [row] = await database.db
    .select({ state: bankConnections.pendingAuthState })
    .from(bankConnections)
    .where(eq(bankConnections.id, connectionId));
  return row?.state ?? null;
}

async function callback(
  _s: Setup,
  client: ReturnType<Setup["app"]["client"]>,
  connectionId: string,
) {
  const state = await stateOf(connectionId);
  const res = await client.get(`/bank/callback?code=abc&state=${state}`);
  expect(res.status).toBe(302);
  return res.headers.get("location");
}

async function newAccount(s: Setup, name: string, withTransaction = false) {
  const acc = await json<{ id: string }>(
    await s.owner.post(`/workspaces/${s.w.home}/accounts`, { name, type: "checking" }),
  );
  if (withTransaction) {
    await s.owner.post(`/workspaces/${s.w.home}/transactions`, {
      accountId: acc.id,
      date: "2026-03-01",
      amount: 100,
    });
  }
  return acc.id;
}

describe("linking a bank", () => {
  it("asks for as long as the bank allows when no validity is given", async () => {
    const s = await setup();
    const res = await s.editor.post(`${s.base}/connections`, {
      aspspName: "Sparkasse",
      aspspCountry: "DE",
    });
    expect(res.status).toBe(201);
    const auth = s.calls.find((c) => c.url.pathname === "/auth")?.body as {
      access: { valid_until: string };
    };
    const days = (Date.parse(auth.access.valid_until) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(179.9);
    expect(days).toBeLessThan(180.1);
  });

  it("lists banks, starts the authorization with the capped validity and completes via callback", async () => {
    const s = await setup();
    const banks = await json<{ aspsps: { name: string; maximumConsentValidityDays: number }[] }>(
      await s.editor.get(`${s.base}/aspsps?country=DE`),
    );
    expect(banks.aspsps[0]).toMatchObject({ name: "Sparkasse", maximumConsentValidityDays: 180 });

    const res = await s.editor.post(`${s.base}/connections`, {
      aspspName: "Short Bank",
      aspspCountry: "DE",
      validityDays: 90,
    });
    expect(res.status).toBe(201);
    const { url, connectionId } = await json<{ url: string; connectionId: string }>(res);
    expect(url).toBe("https://bank.example/auth");
    const auth = s.calls.find((c) => c.url.pathname === "/auth")?.body as {
      access: { valid_until: string };
      redirect_url: string;
      state: string;
      psu_type: string;
    };
    expect(auth.redirect_url).toBe(`${APP_URL}/api/bank/callback`);
    expect(auth.psu_type).toBe("personal");
    const days = (Date.parse(auth.access.valid_until) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
    expect((await list(s))[0]?.status).toBe("pending_authorization");

    const location = await callback(s, s.editor, connectionId);
    expect(location).toBe(`/workspaces/${s.w.home}/bank?connection=${connectionId}`);
    const [connection] = await list(s);
    expect(connection).toMatchObject({ status: "active", syncSchedule: "twice_daily" });
    expect(connection?.bankAccounts.map((a) => a.iban)).toEqual(["DE001", "DE002"]);
    expect(await stateOf(connectionId)).toBeNull();
    expect(auth.state).toBeTruthy();
  });

  it("answers 409 without credentials, 400 for unknown banks and removes the pending row on failure", async () => {
    const s = await setup();
    const bad = await s.editor.post(`${s.base}/connections`, {
      aspspName: "Nope",
      aspspCountry: "DE",
    });
    expect(bad.status).toBe(400);
    expect(await list(s)).toEqual([]);
    await database.client.exec("delete from bank_provider_credentials");
    expect((await s.editor.get(`${s.base}/aspsps`)).status).toBe(409);
    expect(
      (await s.editor.post(`${s.base}/connections`, { aspspName: "Sparkasse", aspspCountry: "DE" }))
        .status,
    ).toBe(409);
  });

  it("rejects callbacks with unknown state, a state of another budget or without edit rights", async () => {
    const s = await setup();
    const res = await s.editor.post(`${s.base}/connections`, {
      aspspName: "Sparkasse",
      aspspCountry: "DE",
    });
    const { connectionId } = await json<{ connectionId: string }>(res);
    const state = await stateOf(connectionId);

    // unknown
    const unknown = await s.editor.get("/bank/callback?code=abc&state=nope");
    expect(unknown.headers.get("location")).toBe("/");
    // outsider (member of another budget only) and viewer
    expect(
      (await s.outsider.get(`/bank/callback?code=abc&state=${state}`)).headers.get("location"),
    ).toBe("/");
    expect(
      (await s.viewer.get(`/bank/callback?code=abc&state=${state}`)).headers.get("location"),
    ).toBe("/");
    expect(s.calls.some((c) => c.url.pathname === "/sessions")).toBe(false);
    // no session at all
    expect((await s.app.client().get(`/bank/callback?code=abc&state=${state}`)).status).toBe(401);
    // still usable by the rightful user
    expect(await callback(s, s.editor, connectionId)).toContain("connection=");
    // state is single-use
    expect(
      (await s.editor.get(`/bank/callback?code=abc&state=${state}`)).headers.get("location"),
    ).toBe("/");
  });

  it("drops a connection whose authorization the user cancelled", async () => {
    const s = await setup();
    const { connectionId } = await json<{ connectionId: string }>(
      await s.editor.post(`${s.base}/connections`, { aspspName: "Sparkasse", aspspCountry: "DE" }),
    );
    const state = await stateOf(connectionId);
    const res = await s.editor.get(`/bank/callback?error=access_denied&state=${state}`);
    expect(res.headers.get("location")).toBe(
      `/workspaces/${s.w.home}/bank?bankError=access_denied`,
    );
    expect(await list(s)).toEqual([]);
  });

  it("only lets editors link and viewers read", async () => {
    const s = await setup();
    expect((await s.viewer.get(`${s.base}/aspsps`)).status).toBe(403);
    expect(
      (await s.viewer.post(`${s.base}/connections`, { aspspName: "Sparkasse", aspspCountry: "DE" }))
        .status,
    ).toBe(403);
    expect((await s.viewer.get(`${s.base}/connections`)).status).toBe(200);
    expect((await s.outsider.get(`${s.base}/connections`)).status).toBe(404);
  });
});

describe("re-authorization", () => {
  it("keeps the row and mappings, matches by uid then IBAN, flags vanished accounts and drops the old session", async () => {
    const s = await setup();
    const id = await link(s);
    const [before] = await list(s);
    const giro = before?.bankAccounts.find((a) => a.iban === "DE001");
    const tages = before?.bankAccounts.find((a) => a.iban === "DE002");
    const mapped = await newAccount(s, "Giro", true);
    expect(
      (
        await s.editor.request("PUT", `${s.base}/connections/${id}/accounts/${giro?.id}`, {
          accountId: mapped,
        })
      ).status,
    ).toBe(200);

    // New session: Giro's uid changed (match by IBAN), Tagesgeld is gone, a new account appears.
    s.bank.accounts = [
      { uid: "uid-9", iban: "DE001", name: "Giro neu" },
      { uid: "uid-3", iban: "DE003", name: "Kreditkarte" },
    ];
    const re = await s.editor.post(`${s.base}/connections/${id}/reauthorize`, {});
    expect(re.status).toBe(200);
    expect(await callback(s, s.editor, id)).toBe(`/workspaces/${s.w.home}/bank?connection=${id}`);

    const [after] = await list(s);
    expect(after?.bankAccounts).toHaveLength(3);
    const giroAfter = after?.bankAccounts.find((a) => a.id === giro?.id);
    expect(giroAfter).toMatchObject({ remoteUid: "uid-9", accountId: mapped, vanishedAt: null });
    expect(after?.bankAccounts.find((a) => a.id === tages?.id)?.vanishedAt).not.toBeNull();
    expect(after?.bankAccounts.find((a) => a.iban === "DE003")?.accountId).toBeNull();
    expect(
      s.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/sessions/session-1"),
    ).toBe(true);
    // The renewal closes the gap right away with a sync of its own.
    const runs = await database.db
      .select({ trigger: importRuns.trigger })
      .from(importRuns)
      .where(eq(importRuns.connectionId, id));
    expect(runs.map((r) => r.trigger)).toEqual(["reauthorization"]);

    // Tagesgeld comes back: flag cleared.
    s.bank.accounts = [{ uid: "uid-2", iban: "DE002" }];
    await s.editor.post(`${s.base}/connections/${id}/reauthorize`, {});
    await callback(s, s.editor, id);
    const [again] = await list(s);
    expect(again?.bankAccounts.find((a) => a.id === tages?.id)?.vanishedAt).toBeNull();
    expect(again?.bankAccounts.find((a) => a.id === giro?.id)?.vanishedAt).not.toBeNull();
  });

  it("ignores errors when deleting the old session and keeps the old session on a failed renewal", async () => {
    const s = await setup();
    const id = await link(s);
    s.bank.deleteFails = true;
    await s.editor.post(`${s.base}/connections/${id}/reauthorize`, {});
    await callback(s, s.editor, id);
    expect((await list(s))[0]?.status).toBe("active");

    await s.editor.post(`${s.base}/connections/${id}/reauthorize`, {});
    const state = await stateOf(id);
    const res = await s.editor.get(`/bank/callback?error=access_denied&state=${state}`);
    expect(res.headers.get("location")).toBe(
      `/workspaces/${s.w.home}/bank?connection=${id}&bankError=access_denied`,
    );
    expect(await list(s)).toHaveLength(1);
  });
});

describe("account mapping", () => {
  it("maps, unmaps, suggests an import start and enforces the rules", async () => {
    const s = await setup();
    const id = await link(s);
    const [connection] = await list(s);
    const [a, b] = connection?.bankAccounts ?? [];
    const put = (bankAccountId: string | undefined, body: unknown, client = s.editor) =>
      client.request("PUT", `${s.base}/connections/${id}/accounts/${bankAccountId}`, body);

    const empty = await newAccount(s, "Leer");
    const used = await newAccount(s, "Benutzt", true);

    const mapEmpty = await json<{ connection: ConnectionJson }>(
      await put(a?.id, { accountId: empty }),
    );
    expect(mapEmpty.connection.bankAccounts.find((x) => x.id === a?.id)).toMatchObject({
      accountId: empty,
      accountName: "Leer",
      importFrom: null,
      suggestedImportFrom: null,
    });

    const mapUsed = await json<{ connection: ConnectionJson }>(
      await put(b?.id, { accountId: used }),
    );
    const usedRow = mapUsed.connection.bankAccounts.find((x) => x.id === b?.id);
    const expected = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    expect(usedRow?.importFrom).toBe(expected);
    expect(usedRow?.suggestedImportFrom).toBe(expected);

    // Not mapped elsewhere
    expect((await put(b?.id, { accountId: empty })).status).toBe(409);
    // Same mapping again, now only changing the date
    const redate = await json<{ connection: ConnectionJson }>(
      await put(b?.id, { accountId: used, importFrom: "2026-01-01" }),
    );
    expect(redate.connection.bankAccounts.find((x) => x.id === b?.id)?.importFrom).toBe(
      "2026-01-01",
    );
    // Account of another budget
    const foreign = await json<{ id: string }>(
      await s.owner.post(`/workspaces/${s.w.other}/accounts`, { name: "X", type: "checking" }),
    );
    expect((await put(a?.id, { accountId: foreign.id })).status).toBe(400);
    // Closed account
    const closed = await newAccount(s, "Zu");
    await s.owner.post(`/workspaces/${s.w.home}/accounts/${closed}/close`);
    expect((await put(a?.id, { accountId: closed })).status).toBe(409);
    // Roles
    expect((await put(a?.id, { accountId: null }, s.viewer)).status).toBe(403);
    // Unmap
    const unmapped = await json<{ connection: ConnectionJson }>(
      await put(a?.id, { accountId: null }),
    );
    expect(unmapped.connection.bankAccounts.find((x) => x.id === a?.id)).toMatchObject({
      accountId: null,
      importFrom: null,
    });
  });

  it("creates a new account in the budget's currency", async () => {
    const s = await setup();
    const id = await link(s);
    const [connection] = await list(s);
    const res = await s.editor.request(
      "PUT",
      `${s.base}/connections/${id}/accounts/${connection?.bankAccounts[0]?.id}`,
      { create: { name: "Sparkasse Giro", type: "checking" } },
    );
    expect(res.status).toBe(200);
    const mapped = (await json<{ connection: ConnectionJson }>(res)).connection.bankAccounts[0];
    expect(mapped?.accountName).toBe("Sparkasse Giro");
    const accounts = await json<{
      accounts: { id: string; name: string; currency: string; onBudget: boolean }[];
    }>(await s.owner.get(`/workspaces/${s.w.home}/accounts`));
    expect(accounts.accounts.find((a) => a.id === mapped?.accountId)).toMatchObject({
      name: "Sparkasse Giro",
      currency: "EUR",
      onBudget: true,
    });
  });

  it("does not reach into other connections or workspaces", async () => {
    const s = await setup();
    const id = await link(s);
    const [connection] = await list(s);
    const bankAccountId = connection?.bankAccounts[0]?.id;
    expect(
      (
        await s.outsider.request("PUT", `${s.base}/connections/${id}/accounts/${bankAccountId}`, {
          accountId: null,
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await s.owner.request(
          "PUT",
          `/workspaces/${s.w.other}/bank/connections/${id}/accounts/${bankAccountId}`,
          { accountId: null },
        )
      ).status,
    ).toBe(404);
  });
});

describe("schedule, healthcheck, attention and deletion", () => {
  it("patches schedule and Healthchecks URL with validation", async () => {
    const s = await setup();
    const id = await link(s);
    const patch = (body: unknown, client = s.editor) =>
      client.patch(`${s.base}/connections/${id}`, body);
    const ok = await json<{ connection: ConnectionJson }>(
      await patch({
        syncSchedule: "four_times_daily",
        healthcheckUrl: "https://hc.example.com/ping/abc",
      }),
    );
    expect(ok.connection).toMatchObject({
      syncSchedule: "four_times_daily",
      healthcheckUrl: "https://hc.example.com/ping/abc",
    });
    expect((await patch({ healthcheckUrl: "ftp://x" })).status).toBe(400);
    expect((await patch({ healthcheckUrl: "nonsense" })).status).toBe(400);
    expect((await patch({ syncSchedule: "hourly" })).status).toBe(400);
    expect((await patch({ syncSchedule: "off" }, s.viewer)).status).toBe(403);
    const cleared = await json<{ connection: ConnectionJson }>(
      await patch({ healthcheckUrl: null }),
    );
    expect(cleared.connection).toMatchObject({
      healthcheckUrl: null,
      syncSchedule: "four_times_daily",
    });
  });

  it("sends a test ping and answers only ok, failed or rejected", async () => {
    const s = await setup();
    const id = await link(s);
    const ping = (client = s.editor) => client.post(`${s.base}/connections/${id}/test-ping`);
    expect((await ping()).status).toBe(409);
    await s.editor.patch(`${s.base}/connections/${id}`, {
      healthcheckUrl: "https://hc.example.com/ping/abc",
    });
    const res = await ping();
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ result: "ok" });
    expect(s.bank.pings[0]?.method).toBe("POST");
    expect(s.bank.pings[0]?.url.pathname).toBe("/ping/abc");

    // Whatever Healthchecks (or something else) answers, the caller only learns "failed".
    for (const status of [301, 404, 500, 503]) {
      s.bank.pingStatus = status;
      const failed = await ping();
      expect(failed.status).toBe(200);
      expect(await json(failed)).toEqual({ result: "failed" });
    }
    s.bank.pingStatus = 200;
    expect((await ping(s.viewer)).status).toBe(403);
  });

  it("a test ping into the internal network is rejected before anything is sent", async () => {
    const s = await setup();
    const id = await link(s);
    const ping = () => s.editor.post(`${s.base}/connections/${id}/test-ping`);
    // A URL stored before the check existed, or a name that was public when it was saved.
    for (const url of [
      "http://192.168.1.1/",
      "http://localhost:3000/api/health",
      "http://updater:8080/",
      "http://169.254.169.254/latest/meta-data/",
    ]) {
      await database.db
        .update(bankConnections)
        .set({ healthcheckUrl: url })
        .where(eq(bankConnections.id, id));
      const res = await ping();
      expect(res.status, url).toBe(200);
      expect(await json(res), url).toEqual({ result: "rejected" });
    }
    await database.db
      .update(bankConnections)
      .set({ healthcheckUrl: "https://hc.example.com/ping/abc" })
      .where(eq(bankConnections.id, id));
    s.bank.dns = [{ address: "10.0.0.5", family: 4 }];
    expect(await json(await ping())).toEqual({ result: "rejected" });
    expect(s.bank.pings).toEqual([]);
  });

  it("rejects internal addresses when the URL is saved", async () => {
    const s = await setup();
    const id = await link(s);
    const patch = (healthcheckUrl: string) =>
      s.editor.patch(`${s.base}/connections/${id}`, { healthcheckUrl });
    for (const url of [
      "http://127.0.0.1/",
      "http://10.0.0.1/ping/abc",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://[::1]/",
      "http://[::ffff:7f00:1]/",
      "http://2130706433/",
      "http://0x7f.1/",
      "http://0177.0.0.1/",
      "http://localhost/",
      "http://updater:8080/",
      "http://db/",
    ]) {
      const res = await patch(url);
      expect(res.status, url).toBe(400);
      expect(await json(res), url).toEqual({ error: "healthcheck_url_not_allowed" });
    }
    expect(await json(await patch("https://user:pw@hc.example.com/x"))).toEqual({
      error: "healthcheck_url_invalid",
    });
    // A public-looking name that resolves into the internal network, or not at all.
    s.bank.dns = [{ address: "192.168.1.10", family: 4 }];
    expect(await json(await patch("https://hc.example.com/x"))).toEqual({
      error: "healthcheck_url_not_allowed",
    });
    s.bank.dns = [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ];
    expect((await patch("https://hc.example.com/x")).status).toBe(400);
    s.bank.dns = [];
    expect((await patch("https://hc.example.com/x")).status).toBe(400);
    expect((await list(s))[0]?.healthcheckUrl).toBeNull();
  });

  it("accepts internal targets the instance owner has allowed", async () => {
    const s = await setup();
    const id = await link(s);
    const patch = (healthcheckUrl: string) =>
      s.editor.patch(`${s.base}/connections/${id}`, { healthcheckUrl });
    expect((await patch("http://hc.home.lan:8000/ping/abc")).status).toBe(400);
    for (const value of ["hc.home.lan", "192.168.1.0/24", "healthchecks"]) {
      expect((await s.owner.post("/admin/healthchecks/allowlist", { value })).status).toBe(201);
    }
    s.bank.dns = [{ address: "192.168.1.20", family: 4 }];
    expect((await patch("http://hc.home.lan:8000/ping/abc")).status).toBe(200);
    expect((await patch("http://192.168.1.20:8000/ping/abc")).status).toBe(200);
    expect((await patch("http://healthchecks:8000/ping/abc")).status).toBe(200);
    expect((await patch("http://192.168.2.20:8000/ping/abc")).status).toBe(400);
    expect((await patch("http://other.home.lan/ping/abc")).status).toBe(400);
    // The editor cannot allow anything.
    expect((await s.editor.post("/admin/healthchecks/allowlist", { value: "x.lan" })).status).toBe(
      403,
    );

    // Removing the entry stops the pings, too.
    await patch("http://hc.home.lan:8000/ping/abc");
    const ping = () => s.editor.post(`${s.base}/connections/${id}/test-ping`);
    expect(await json(await ping())).toEqual({ result: "ok" });
    const { entries } = await json<{ entries: { id: string; value: string }[] }>(
      await s.owner.get("/admin/healthchecks/allowlist"),
    );
    for (const entry of entries) {
      expect((await s.owner.delete(`/admin/healthchecks/allowlist/${entry.id}`)).status).toBe(204);
    }
    expect(await json(await ping())).toEqual({ result: "rejected" });
  });

  it("shows the ping URL to editors only", async () => {
    const s = await setup();
    const id = await link(s);
    const url = "https://hc.example.com/ping/SECRET";
    const saved = await s.editor.patch(`${s.base}/connections/${id}`, { healthcheckUrl: url });
    expect((await json<{ connection: ConnectionJson }>(saved)).connection.healthcheckUrl).toBe(url);

    const seenBy = async (client: typeof s.viewer) =>
      (await json<{ connections: ConnectionJson[] }>(await client.get(`${s.base}/connections`)))
        .connections[0];
    for (const client of [s.owner, s.editor]) {
      expect(await seenBy(client)).toMatchObject({
        healthcheckUrl: url,
        healthcheckConfigured: true,
      });
    }
    const asViewer = await s.viewer.get(`${s.base}/connections`);
    const text = await asViewer.text();
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("hc.example.com");
    expect(JSON.parse(text).connections[0]).toMatchObject({
      healthcheckUrl: null,
      healthcheckConfigured: true,
    });

    // The other places that return a connection, and the remaining endpoints a viewer can read.
    const everywhere = [
      await s.viewer.get(`${s.base}/attention`),
      await s.viewer.get(`${s.base}/connections/${id}/runs`),
    ];
    for (const res of everywhere) expect(await res.text()).not.toContain("SECRET");

    // Not configured: viewers learn that, too.
    await s.editor.patch(`${s.base}/connections/${id}`, { healthcheckUrl: null });
    expect(await seenBy(s.viewer)).toMatchObject({
      healthcheckUrl: null,
      healthcheckConfigured: false,
    });
  });

  it("reports connections that expire soon or have expired", async () => {
    const s = await setup();
    const id = await link(s);
    const attention = async () =>
      (
        await json<{ connections: { id: string; status: string; daysRemaining: number }[] }>(
          await s.viewer.get(`${s.base}/attention`),
        )
      ).connections;
    expect(await attention()).toEqual([]);

    await database.db
      .update(bankConnections)
      .set({ validUntil: new Date(Date.now() + 5 * 86_400_000 - 1000) })
      .where(eq(bankConnections.id, id));
    expect(await attention()).toMatchObject([{ id, status: "active", daysRemaining: 5 }]);

    await database.db
      .update(bankConnections)
      .set({ validUntil: new Date(Date.now() - 1000) })
      .where(eq(bankConnections.id, id));
    expect(await attention()).toMatchObject([{ id, status: "expired", daysRemaining: 0 }]);
    expect((await list(s))[0]?.status).toBe("expired");
  });

  it("deletes the session and the connection but keeps mapped accounts", async () => {
    const s = await setup();
    const id = await link(s);
    const [connection] = await list(s);
    const account = await newAccount(s, "Giro", true);
    await s.editor.request(
      "PUT",
      `${s.base}/connections/${id}/accounts/${connection?.bankAccounts[0]?.id}`,
      { accountId: account },
    );
    s.bank.deleteFails = true;
    expect((await s.viewer.delete(`${s.base}/connections/${id}`)).status).toBe(403);
    expect((await s.editor.delete(`${s.base}/connections/${id}`)).status).toBe(204);
    expect(
      s.calls.some((c) => c.method === "DELETE" && c.url.pathname === "/sessions/session-1"),
    ).toBe(true);
    expect(await list(s)).toEqual([]);
    expect(await database.db.select().from(bankAccounts)).toEqual([]);
    const accounts = await json<{ accounts: { id: string }[] }>(
      await s.owner.get(`/workspaces/${s.w.home}/accounts`),
    );
    expect(accounts.accounts.map((a) => a.id)).toContain(account);
    expect((await s.editor.delete(`${s.base}/connections/${id}`)).status).toBe(404);
  });
});
