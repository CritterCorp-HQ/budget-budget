/**
 * Loads the demo data set (dataset.ts) into an empty instance. Everything goes through the API,
 * so the data obeys the same rules as data a person enters. Only what the API cannot do (e.g.
 * state an import or a background job would leave) is written directly through `db`.
 */
import type { Database } from "../db/client.ts";
import type { DemoDataset, DemoWorkspace } from "./dataset.ts";

/** What the seed needs from a client: requests to `/api/…` with a session. */
export interface ApiClient {
  request(method: string, path: string, body?: unknown): Promise<Response>;
}

interface FetchApp {
  request(
    input: string,
    init: RequestInit,
    env: { incoming: { socket: { remoteAddress: string } } },
  ): Response | Promise<Response>;
}

/** A browser-like client with a cookie jar that talks to the app in-process (no HTTP server). */
export class InProcessClient implements ApiClient {
  readonly #app: FetchApp;
  readonly #origin: string;
  readonly #cookies = new Map<string, string>();

  constructor(app: FetchApp, appUrl: string) {
    this.#app = app;
    this.#origin = new URL(appUrl).origin;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { origin: this.#origin };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.#cookies.size > 0) {
      headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.#app.request(
      `/api${path}`,
      { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
    for (const line of res.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      const value = pair.slice(eq + 1);
      if (value === "") this.#cookies.delete(pair.slice(0, eq));
      else this.#cookies.set(pair.slice(0, eq), value);
    }
    return res;
  }
}

async function call<T = Record<string, unknown>>(
  client: ApiClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await client.request(method, path, body);
  if (!res.ok) {
    throw new Error(
      `demo seed: ${method} ${path} → ${res.status} ${await res.text()}\n${JSON.stringify(body)}`,
    );
  }
  return (await res.json()) as T;
}

export interface SeedSummary {
  workspaces: number;
}

export async function seedDemo({
  db,
  client,
  dataset,
  today,
  log = () => {},
}: {
  db: Database;
  /** A fresh, logged-out client per call (owner, partner). */
  client: () => ApiClient;
  dataset: DemoDataset;
  today: string;
  log?: (message: string) => void;
}): Promise<SeedSummary> {
  const owner = client();
  await call(owner, "POST", "/auth/sign-up/email", dataset.owner);

  const main = await seedWorkspace({ db, client: owner, workspace: dataset.main, today, log });
  await seedWorkspace({ db, client: owner, workspace: dataset.second, today, log });

  const invite = await call<{ url: string }>(owner, "POST", `/workspaces/${main.id}/invitations`, {
    role: "editor",
  });
  await call(client(), "POST", `/invitations/${invite.url.split("/").pop()}/sign-up`, {
    ...dataset.partner,
  });
  await call(owner, "POST", `/workspaces/${main.id}/invitations`, dataset.invitation);

  return { workspaces: 2 };
}

/** Creates one workspace; the app's domain data for it is loaded here. */
async function seedWorkspace({
  client,
  workspace,
  log,
}: {
  db: Database;
  client: ApiClient;
  workspace: DemoWorkspace;
  today: string;
  log: (message: string) => void;
}): Promise<{ id: string }> {
  log(`workspace ${workspace.name}`);
  return call<{ id: string }>(client, "POST", "/workspaces", { name: workspace.name });
}
