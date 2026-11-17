/**
 * Test harness: the real app on a real PostgreSQL (PGlite, in-process WebAssembly — no Docker)
 * with the real migrations applied. One database per test file; call `reset()` between tests.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createApp } from "../app.ts";
import { createAuth } from "../auth/auth.ts";
import { type Database, drizzleOptions } from "../db/client.ts";
import { migrationsFolder } from "../db/migrate.ts";
import { SecretBox } from "../lib/secret-box.ts";
import type { UpdaterClient } from "../system/updater-client.ts";

export const APP_URL = "http://localhost:3000";

export async function createTestDatabase() {
  const client = new PGlite();
  const pglite = drizzle(client, drizzleOptions);
  await migrate(pglite, { migrationsFolder });
  const db = pglite as unknown as Database;
  return {
    db,
    /** The raw PGlite handle, for DDL and assertions on stored data. */
    client,
    /** Empties all data (keeps the schema). Cascades from users and budgets reach everything. */
    async reset() {
      await client.exec("truncate table users, budgets, verifications cascade");
    },
    close: () => client.close(),
  };
}

/** A browser-like client with a cookie jar, talking to the app in-process. */
export class TestClient {
  readonly #app: ReturnType<typeof createApp>;
  readonly #cookies = new Map<string, string>();

  constructor(app: ReturnType<typeof createApp>) {
    this.#app = app;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { origin: APP_URL };
    const hasBody = body !== undefined && method !== "GET" && method !== "HEAD";
    if (hasBody) headers["content-type"] = "application/json";
    if (this.#cookies.size > 0) {
      headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.#app.request(`/api${path}`, {
      method,
      headers,
      ...(hasBody && { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      if (value === "") this.#cookies.delete(name);
      else this.#cookies.set(name, value);
    }
    return res;
  }

  get = (path: string) => this.request("GET", path);
  post = (path: string, body?: unknown) => this.request("POST", path, body ?? {});
  patch = (path: string, body: unknown) => this.request("PATCH", path, body);
  delete = (path: string) => this.request("DELETE", path);

  /** Signs up through the auth API; first call on an empty instance creates the owner. */
  signUp(email: string, name = email.split("@")[0] ?? "User") {
    return this.post("/auth/sign-up/email", { email, name, password: "correct horse battery" });
  }

  signIn(email: string) {
    return this.post("/auth/sign-in/email", { email, password: "correct horse battery" });
  }
}

export function createTestApp(
  db: Database,
  {
    updater,
    version = "test",
    webDist,
    fetch = unexpectedFetch,
    today,
    rateLimit,
  }: {
    updater?: UpdaterClient | undefined;
    version?: string;
    webDist?: string;
    /** Fake for outgoing HTTP (Enable Banking, Healthchecks). By default any call fails the test. */
    fetch?: typeof globalThis.fetch;
    /** Pins today's date ("YYYY-MM-DD") for scheduled transactions. */
    today?: (() => string) | undefined;
    /** better-auth's rate limiter, off in tests unless asked for. */
    rateLimit?: { enabled: boolean };
  } = {},
) {
  const auth = createAuth({
    db,
    secret: "test-secret-test-secret-test-secret-00",
    baseURL: APP_URL,
    ...(rateLimit && { rateLimit }),
  });
  const secrets = new SecretBox("test-secret-test-secret-test-secret-00");
  const app = createApp({
    db,
    auth,
    appUrl: APP_URL,
    version,
    webDist,
    updater,
    secrets,
    fetch,
    today,
  });
  return { app, secrets, client: () => new TestClient(app) };
}

const unexpectedFetch: typeof fetch = async (input) => {
  throw new Error(`Unexpected outgoing request in test: ${String(input)}`);
};
