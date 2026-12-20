/**
 * Loads the demo data set (dataset.ts) into an empty instance. Everything goes through the API,
 * so the data obeys the same rules as data a person enters. Only what the API cannot do (e.g.
 * state an import or a background job would leave) is written directly through `db`.
 */
import { SINGLE_PERSON_MODE } from "@app-template/core";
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
  setupToken,
  db,
  client,
  dataset,
  today,
  log = () => {},
  singlePerson = SINGLE_PERSON_MODE,
}: {
  setupToken: string;
  db: Database;
  /** A fresh, logged-out client per call (owner, partner). */
  client: () => ApiClient;
  dataset: DemoDataset;
  today: string;
  log?: (message: string) => void;
  /** Single-person mode: only the owner and the main workspace (docs/platform.md). */
  singlePerson?: boolean;
}): Promise<SeedSummary> {
  const owner = client();
  await call(owner, "POST", "/auth/sign-up/email", { ...dataset.owner, setupToken });

  if (singlePerson) {
    // The account's workspace exists as soon as the app asks for it; the demo names it.
    const me = await call<{ workspaces: { id: string }[] }>(owner, "GET", "/me");
    const own = me.workspaces[0];
    if (!own) throw new Error("demo seed: no workspace in single-person mode");
    await call(owner, "PATCH", `/workspaces/${own.id}`, { name: dataset.main.name });
    await seedWorkspace({ db, client: owner, id: own.id, workspace: dataset.main, today, log });
    return { workspaces: 1 };
  }

  const main = await createWorkspace(owner, dataset.main);
  await seedWorkspace({ db, client: owner, id: main.id, workspace: dataset.main, today, log });
  const second = await createWorkspace(owner, dataset.second);
  await seedWorkspace({ db, client: owner, id: second.id, workspace: dataset.second, today, log });

  const invite = await call<{ url: string }>(owner, "POST", `/workspaces/${main.id}/invitations`, {
    role: "editor",
  });
  await call(client(), "POST", `/invitations/${invite.url.split("/").pop()}/sign-up`, {
    ...dataset.partner,
  });
  await call(owner, "POST", `/workspaces/${main.id}/invitations`, dataset.invitation);

  return { workspaces: 2 };
}

function createWorkspace(client: ApiClient, workspace: DemoWorkspace): Promise<{ id: string }> {
  return call<{ id: string }>(client, "POST", "/workspaces", { name: workspace.name });
}

/** Loads the app's domain data into one workspace (`id`). */
async function seedWorkspace({
  workspace,
  log,
}: {
  db: Database;
  client: ApiClient;
  id: string;
  workspace: DemoWorkspace;
  today: string;
  log: (message: string) => void;
}): Promise<void> {
  log(`workspace ${workspace.name}`);
}
