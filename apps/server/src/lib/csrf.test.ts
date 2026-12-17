import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_URL, createTestApp, createTestDatabase, TEST_SETUP_TOKEN } from "../test/harness.ts";
import { appOrigin } from "./csrf.ts";

describe("CSRF protection (ADR 0026)", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  beforeAll(async () => {
    database = await createTestDatabase();
  });
  afterAll(() => database.close());
  beforeEach(() => database.reset());

  const warn = vi.fn();
  beforeEach(() => warn.mockClear());

  function setup() {
    const { app, client } = createTestApp(database.db, { log: { warn } });
    /** A request exactly as given: no implicit Origin, unlike the test client. */
    const send = (
      method: string,
      path: string,
      headers: Record<string, string> = {},
      body?: string,
    ) => app.request(path, { method, headers, ...(body !== undefined && { body }) });
    const json = (headers: Record<string, string> = {}) => ({
      "content-type": "application/json",
      ...headers,
    });
    return { app, client, send, json };
  }

  /** The two kinds of route: one of ours and one of better-auth's. */
  const targets = [
    {
      name: "an API route",
      path: "/api/account/sessions/revoke-others",
      body: undefined,
      // No session: reaching the route's own check (401) means the guard let it through.
      allowed: 401,
    },
    {
      name: "a better-auth route",
      path: "/api/auth/sign-in/email",
      body: JSON.stringify({ email: "nobody@example.com", password: "wrong password here" }),
      allowed: 401,
    },
  ];

  describe.each(targets)("on $name", ({ path, body, allowed }) => {
    const call = (
      send: ReturnType<typeof setup>["send"],
      headers: Record<string, string>,
      method = "POST",
    ) =>
      send(
        method,
        path,
        body === undefined ? headers : { "content-type": "application/json", ...headers },
        body,
      );

    it("accepts the app's own origin", async () => {
      const { send } = setup();
      expect((await call(send, { origin: APP_URL })).status).toBe(allowed);
      expect((await call(send, { origin: APP_URL, "sec-fetch-site": "same-origin" })).status).toBe(
        allowed,
      );
    });

    it.each([
      ["a foreign origin", { origin: "https://evil.example" }],
      ["a same-site subdomain", { origin: "http://sibling.localhost:3000" }],
      ["a parent-domain look-alike", { origin: "http://localhost:3000.evil.example" }],
      ["another port", { origin: "http://localhost:3001" }],
      ["another scheme", { origin: "https://localhost:3000" }],
      ["a trailing slash (browsers never send one)", { origin: `${APP_URL}/` }],
      ["Origin: null", { origin: "null" }],
      ["an empty Origin", { origin: "" }],
      ["an Origin that is not a URL", { origin: "banana" }],
      ["cross-site Sec-Fetch-Site without Origin", { "sec-fetch-site": "cross-site" }],
      ["same-site Sec-Fetch-Site without Origin", { "sec-fetch-site": "same-site" }],
      ["Sec-Fetch-Site: none without Origin", { "sec-fetch-site": "none" }],
      [
        "cross-site Sec-Fetch-Site despite the right Origin",
        { origin: APP_URL, "sec-fetch-site": "cross-site" },
      ],
      [
        "same-site Sec-Fetch-Site despite the right Origin",
        { origin: APP_URL, "sec-fetch-site": "same-site" },
      ],
      ["a foreign Referer without Origin", { referer: "https://evil.example/page" }],
      ["an unparsable Referer without Origin", { referer: "not a url" }],
    ])("rejects %s", async (_name, headers) => {
      const { send } = setup();
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        const res = await call(send, headers, method);
        expect(res.status, method).toBe(403);
        expect(await res.json()).toEqual({ error: "forbidden_origin" });
      }
    });

    it("lets requests with neither Origin, Sec-Fetch-Site nor Referer through (curl, scripts)", async () => {
      const { send } = setup();
      expect((await call(send, {})).status).toBe(allowed);
    });

    it("accepts the app's own Referer when there is no Origin", async () => {
      const { send } = setup();
      expect((await call(send, { referer: `${APP_URL}/workspaces/x` })).status).toBe(allowed);
    });

    it("does not touch GET, HEAD or OPTIONS", async () => {
      const { send } = setup();
      for (const method of ["GET", "HEAD", "OPTIONS"]) {
        const res = await send(method, path, {
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
        });
        expect(res.status, method).not.toBe(403);
      }
    });
  });

  it("covers the whole /api tree, also paths that don't exist", async () => {
    const { send, json } = setup();
    const foreign = json({ origin: "https://evil.example" });
    expect((await send("POST", "/api/nope", foreign, "{}")).status).toBe(403);
    expect((await send("POST", "/api/workspaces/x/unknown/deep", foreign, "{}")).status).toBe(403);
    expect((await send("DELETE", "/api", foreign)).status).toBe(403);
    expect((await send("POST", "/api/nope", json({ origin: APP_URL }), "{}")).status).toBe(404);
  });

  it("does not change anything for a signed-in victim when the request is foreign", async () => {
    const { send, json } = setup();
    const signUp = await send(
      "POST",
      "/api/auth/sign-up/email",
      json({ origin: APP_URL }),
      JSON.stringify({
        name: "Owner",
        setupToken: TEST_SETUP_TOKEN,
        email: "owner@example.com",
        password: "correct horse battery",
      }),
    );
    expect(signUp.status).toBe(200);
    const cookie = signUp.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const session = () => send("GET", "/api/me", { cookie });
    expect((await session()).status).toBe(200);

    // What a form on a sibling subdomain can send: the cookie travels, no JSON, no preflight.
    for (const headers of [
      { origin: "http://evil.localhost:3000" },
      { origin: "null" },
      { "sec-fetch-site": "same-site" },
    ]) {
      const form = { cookie, "content-type": "application/x-www-form-urlencoded", ...headers };
      expect((await send("POST", "/api/auth/sign-out", form, "x=1")).status).toBe(403);
      expect((await send("POST", "/api/account/sessions/revoke-others", form)).status).toBe(403);
      expect((await send("POST", "/api/auth/sign-out", { cookie, ...headers }, "{}")).status).toBe(
        403,
      );
    }
    expect((await session()).status).toBe(200);

    // The same request from the app itself works.
    const out = await send("POST", "/api/auth/sign-out", json({ cookie, origin: APP_URL }), "{}");
    expect(out.status).toBe(200);
    expect((await session()).status).toBe(401);
  });

  it("protects the instance owner's admin routes, e.g. the SSRF allowlist and user management", async () => {
    const { send, json } = setup();
    const signUp = await send(
      "POST",
      "/api/auth/sign-up/email",
      json({ origin: APP_URL }),
      JSON.stringify({
        name: "Owner",
        setupToken: TEST_SETUP_TOKEN,
        email: "owner@example.com",
        password: "correct horse battery",
      }),
    );
    const cookie = signUp.headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const id = "00000000-0000-4000-8000-000000000000";
    const allowlist = async () =>
      (
        (await (await send("GET", "/api/admin/healthchecks/allowlist", { cookie })).json()) as {
          entries: unknown[];
        }
      ).entries;

    const requests: [string, string, string?][] = [
      ["POST", "/api/admin/healthchecks/allowlist", JSON.stringify({ value: "10.0.0.5" })],
      ["DELETE", `/api/admin/healthchecks/allowlist/${id}`],
      ["POST", `/api/admin/users/${id}/disable`],
      ["POST", `/api/admin/users/${id}/enable`],
      ["DELETE", `/api/admin/users/${id}`],
      ["POST", "/api/admin/system/update"],
      ["POST", "/api/admin/system/channel", JSON.stringify({ channel: "dev" })],
      ["DELETE", `/api/account/sessions/${id}`],
    ];
    for (const [method, path, body] of requests) {
      for (const headers of [
        { origin: "http://evil.localhost:3000" },
        { origin: "null" },
        { "sec-fetch-site": "same-site" },
        // A plain <form>: cookie, no origin check from the browser's side, form content type.
        { "content-type": "application/x-www-form-urlencoded" },
      ]) {
        const res = await send(method, path, { cookie, ...(body && json()), ...headers }, body);
        expect([403, 415], `${method} ${path} ${JSON.stringify(headers)}`).toContain(res.status);
      }
    }
    expect(await allowlist()).toEqual([]);

    // From the app itself the same requests reach their routes (anything but the guard's answers).
    for (const [method, path, body] of requests) {
      const own = await send(method, path, { cookie, ...(body && json()), origin: APP_URL }, body);
      expect([403, 415], `${method} ${path}`).not.toContain(own.status);
    }
    expect(await allowlist()).toHaveLength(1);
  });

  describe("request bodies", () => {
    it.each([
      ["text/plain", "{}"],
      ["application/x-www-form-urlencoded", "a=b"],
      ["multipart/form-data; boundary=x", "--x--"],
    ])("rejects %s with 415, on both kinds of route", async (type, body) => {
      const { send } = setup();
      for (const path of ["/api/account/sessions/revoke-others", "/api/auth/sign-in/email"]) {
        const res = await send("POST", path, { origin: APP_URL, "content-type": type }, body);
        expect(res.status, path).toBe(415);
      }
    });

    it("rejects an empty form post, which browsers send with a content type", async () => {
      const { send } = setup();
      for (const type of [
        "application/x-www-form-urlencoded",
        "text/plain",
        "multipart/form-data; boundary=x",
      ]) {
        const res = await send("POST", "/api/account/sessions/revoke-others", {
          origin: APP_URL,
          "content-type": type,
          "content-length": "0",
        });
        expect(res.status, type).toBe(415);
      }
    });

    it("rejects a body without Content-Type", async () => {
      const { send } = setup();
      const res = await send("POST", "/api/auth/sign-in/email", { origin: APP_URL }, "{}");
      expect(res.status).toBe(415);
    });

    it("accepts JSON, with parameters and in any case, and bodyless requests", async () => {
      const { send } = setup();
      const path = "/api/auth/sign-in/email";
      for (const type of ["application/json", "Application/JSON; charset=utf-8"]) {
        const res = await send("POST", path, { origin: APP_URL, "content-type": type }, "{}");
        expect(res.status, type).not.toBe(415);
      }
      const bodyless = await send("POST", "/api/account/sessions/revoke-others", {
        origin: APP_URL,
      });
      expect(bodyless.status).toBe(401);
    });

    it("checks the origin before the content type", async () => {
      const { send } = setup();
      const res = await send(
        "POST",
        "/api/auth/sign-in/email",
        { origin: "https://evil.example", "content-type": "text/plain" },
        "x",
      );
      expect(res.status).toBe(403);
    });
  });

  describe("diagnosis", () => {
    it("logs a rejection once per distinct origin and names APP_URL", async () => {
      const { send } = setup();
      const wrong = { origin: "https://budget.example.com" };
      for (let i = 0; i < 3; i++) await send("POST", "/api/auth/sign-out", wrong);
      await send("POST", "/api/auth/sign-out", { origin: "https://other.example" });
      expect(warn).toHaveBeenCalledTimes(2);
      const [fields, message] = warn.mock.calls[0] as [Record<string, unknown>, string];
      expect(fields).toMatchObject({
        reason: "origin",
        seen: "https://budget.example.com",
        expected: APP_URL,
      });
      expect(message).toContain("APP_URL");
    });

    it("caps what a hostile page can write to the log", async () => {
      const { send } = setup();
      for (let i = 0; i < 100; i++) {
        await send("POST", "/api/auth/sign-out", { origin: `https://evil${i}.example` });
      }
      expect(warn.mock.calls.length).toBeLessThanOrEqual(20);
    });
  });
});

describe("appOrigin", () => {
  it("is the origin browsers send", () => {
    expect(appOrigin("https://budget.example.com/")).toBe("https://budget.example.com");
    expect(appOrigin("https://Budget.Example.com:443")).toBe("https://budget.example.com");
    expect(appOrigin("http://192.168.1.5:3000/some/path")).toBe("http://192.168.1.5:3000");
  });
});
