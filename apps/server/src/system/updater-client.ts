import type { Channel, UpdaterStatus } from "@budget-budget/updater";

export class UpdaterError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "UpdaterError";
    this.status = status;
  }
}

/** Client for the updater sidecar's internal API (apps/updater/src/server.ts). */
export class UpdaterClient {
  readonly #baseUrl: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;

  constructor(baseUrl: string, token: string, { fetch: fetchImpl = fetch } = {}) {
    this.#baseUrl = baseUrl.replace(/\/+$/, "");
    this.#token = token;
    this.#fetch = fetchImpl;
  }

  status(): Promise<UpdaterStatus> {
    return this.#request("GET", "/status", 5_000);
  }

  /** Pulls the image, which can take a while on slow connections. */
  check(): Promise<UpdaterStatus> {
    return this.#request("POST", "/check", 10 * 60_000);
  }

  update(): Promise<UpdaterStatus> {
    return this.#request("POST", "/update", 10_000);
  }

  /** Switches the channel and checks it, which pulls like check(). */
  setChannel(channel: Channel): Promise<UpdaterStatus> {
    return this.#request("POST", "/channel", 10 * 60_000, { channel });
  }

  async #request(
    method: string,
    path: string,
    timeoutMs: number,
    body?: unknown,
  ): Promise<UpdaterStatus> {
    const response = await this.#fetch(`${this.#baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.#token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const result = (await response.json().catch(() => ({}))) as { message?: string };
    if (!response.ok) {
      throw new UpdaterError(
        response.status,
        result.message ?? `Updater responded ${response.status}`,
      );
    }
    return result as UpdaterStatus;
  }
}
