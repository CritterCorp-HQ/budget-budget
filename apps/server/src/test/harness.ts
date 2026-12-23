/**
 * Test harness: the real app on a real PostgreSQL (PGlite, in-process WebAssembly — no Docker)
 * with the real migrations applied. One database per test file; call `reset()` between tests.
 */
import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { type AppDeps, createApp } from "../app.ts";
import { type AuthOptions, createAuth } from "../auth/auth.ts";
import { type Database, drizzleOptions } from "../db/client.ts";
import { migrationsFolder } from "../db/migrate.ts";
import type { HealthchecksDeps } from "../integrations/healthchecks/healthchecks.ts";
import type {
  PingRequest,
  PingTransport,
  Resolver,
} from "../integrations/healthchecks/transport.ts";
import { trustedProxies } from "../lib/client-ip.ts";
import type { CsrfLog } from "../lib/csrf.ts";
import { SecretBox } from "../lib/secret-box.ts";
import type { UpdaterClient } from "../system/updater-client.ts";

/**
 * Almost every test signs up several users; better-auth's scrypt would cost most of the suite's
 * run time. Keeps the semantics (only the right password verifies, hashes differ per call).
 */
const fastPasswordHasher: NonNullable<AuthOptions["passwordHasher"]> = {
  hash: async (password) => `test:${randomUUID()}:${password}`,
  verify: async ({ hash, password }) => hash.endsWith(`:${password}`),
};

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
    /** Empties all data (keeps the schema). Cascades from users and workspaces reach everything. */
    async reset() {
      await client.exec(
        "truncate table users, workspaces, verifications, sign_in_attempts, healthcheck_allowlist, price_overview, price_series cascade",
      );
    },
    close: () => client.close(),
  };
}

export interface ClientOptions {
  /** Socket address the requests come from (as the Node server reports it). */
  peer?: string;
  /** Sent with every request, e.g. `x-forwarded-for`. */
  headers?: Record<string, string>;
}

export const TEST_SETUP_TOKEN = "test-only-setup-token";

/** A browser-like client with a cookie jar, talking to the app in-process. */
export class TestClient {
  readonly #app: ReturnType<typeof createApp>;
  readonly #cookies = new Map<string, string>();
  readonly #peer: string;
  readonly #headers: Record<string, string>;

  constructor(
    app: ReturnType<typeof createApp>,
    { peer = "127.0.0.1", headers = {} }: ClientOptions = {},
  ) {
    this.#app = app;
    this.#peer = peer;
    this.#headers = headers;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { ...this.#headers, origin: APP_URL };
    const hasBody = body !== undefined && method !== "GET" && method !== "HEAD";
    if (hasBody) headers["content-type"] = "application/json";
    if (this.#cookies.size > 0) {
      headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.#app.request(
      `/api${path}`,
      {
        method,
        headers,
        ...(hasBody && { body: JSON.stringify(body) }),
      },
      { incoming: { socket: { remoteAddress: this.#peer } } },
    );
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
  put = (path: string, body: unknown) => this.request("PUT", path, body);
  delete = (path: string) => this.request("DELETE", path);

  /** Signs up through the auth API; first call on an empty instance creates the owner. */
  signUp(email: string, name = email.split("@")[0] ?? "User") {
    return this.post("/auth/sign-up/email", {
      setupToken: TEST_SETUP_TOKEN,
      email,
      name,
      password: "correct horse battery",
    });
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
    healthchecks = {},
    singlePerson = false,
    today,
    rateLimit = { enabled: false },
    proxies,
    breachCheck,
    log,
    deps,
  }: {
    updater?: UpdaterClient | undefined;
    version?: string;
    webDist?: string;
    /** Fake for outgoing HTTP (Enable Banking, Healthchecks). By default any call fails the test. */
    fetch?: typeof globalThis.fetch;
    /**
     * Fakes for Healthchecks pings. By default DNS answers a public address for every name and
     * any ping fails the test.
     */
    healthchecks?: HealthchecksDeps;
    /**
     * Single-person mode. Off by default whatever the app sets, so the platform's tests (and
     * isolation tests with several workspaces) run unchanged; tests of the mode switch it on.
     */
    singlePerson?: boolean;
    /** Pins today's date ("YYYY-MM-DD") for scheduled transactions. */
    today?: (() => string) | undefined;
    /** better-auth's rate limiter, off in tests unless asked for. */
    rateLimit?: { enabled: boolean };
    /** Reverse proxies whose `X-Forwarded-For` is believed (`TRUSTED_PROXIES`). */
    proxies?: readonly string[];
    /** Breached-password check; off in tests unless given (with a fake `fetch`). */
    breachCheck?: AuthOptions["breachCheck"];
    /** Receives the warnings about rejected cross-origin requests. */
    log?: CsrfLog;
    /** Further dependencies of the app's own areas (e.g. a background job runner). */
    deps?: Partial<AppDeps>;
  } = {},
) {
  const auth = createAuth({
    setupToken: TEST_SETUP_TOKEN,
    db,
    secret: "test-secret-test-secret-test-secret-00",
    baseURL: APP_URL,
    rateLimit,
    breachCheck,
    passwordHasher: fastPasswordHasher,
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
    healthchecks: { resolve: publicResolver, transport: unexpectedPing, ...healthchecks },
    singlePerson,
    today,
    proxies: proxies && trustedProxies(proxies),
    log,
    ...deps,
  });
  return { app, secrets, client: (options?: ClientOptions) => new TestClient(app, options) };
}

/** A public address (example.com) for every name. */
export const publicResolver: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];

/**
 * Wraps a fake ping handler so that, like a real socket, it first turns a host name into an
 * address through the `lookup` hook it is given (and fails if that refuses).
 */
export function resolvingTransport(
  send: (request: PingRequest) => Promise<{ status: number }>,
): PingTransport {
  return async (request) => {
    if (!isIP(request.url.hostname.replace(/^\[|\]$/g, ""))) {
      await new Promise<void>((resolve, reject) => {
        request.lookup(request.url.hostname, { all: true }, ((error: Error | null) =>
          error ? reject(error) : resolve()) as never);
      });
    }
    return send(request);
  };
}

const unexpectedPing: PingTransport = async ({ url }) => {
  throw new Error(`Unexpected Healthchecks ping in test: ${url.origin}`);
};

const unexpectedFetch: typeof fetch = async (input) => {
  throw new Error(`Unexpected outgoing request in test: ${String(input)}`);
};
