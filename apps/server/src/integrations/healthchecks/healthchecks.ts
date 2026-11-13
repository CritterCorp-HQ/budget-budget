/**
 * Reports import runs to a Healthchecks instance (https://healthchecks.io or
 * self-hosted) via its Pings API: https://healthchecks.io/docs/http_api/
 *
 * The ping URL is either `<base>/<uuid>` or `<base>/<ping-key>/<slug>`; both
 * accept the same suffixes, so we treat it as opaque.
 *
 * Pinging must never break an import, so failures are swallowed and reported
 * through `onError`.
 */

/** Healthchecks stores at most 100 kB of a ping body by default. */
const MAX_BODY_BYTES = 100_000;

export interface HealthcheckPingerOptions {
  timeoutMs?: number;
  fetch?: typeof fetch;
  onError?: (error: unknown) => void;
}

export class HealthcheckPinger {
  readonly #pingUrl: string;
  readonly #timeoutMs: number;
  readonly #fetch: typeof fetch;
  readonly #onError: (error: unknown) => void;

  constructor(pingUrl: string, options: HealthcheckPingerOptions = {}) {
    this.#pingUrl = pingUrl.replace(/\/+$/, "");
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#fetch = options.fetch ?? fetch;
    this.#onError = options.onError ?? (() => {});
  }

  /** Signals the start of a run so Healthchecks can measure its duration. */
  start(runId: string): Promise<void> {
    return this.#ping("/start", runId);
  }

  success(runId: string, log?: string): Promise<void> {
    return this.#ping("", runId, log);
  }

  fail(runId: string, log?: string): Promise<void> {
    return this.#ping("/fail", runId, log);
  }

  /** Attaches information to the check without changing its state. */
  log(runId: string, log: string): Promise<void> {
    return this.#ping("/log", runId, log);
  }

  async #ping(suffix: string, runId: string, body?: string): Promise<void> {
    const url = new URL(this.#pingUrl + suffix);
    url.searchParams.set("rid", runId);
    try {
      const response = await this.#fetch(url, {
        method: "POST",
        ...(body === undefined ? {} : { body: truncate(body) }),
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      if (!response.ok) {
        throw new Error(`Healthchecks ping ${suffix || "/"} responded with ${response.status}`);
      }
    } catch (error) {
      this.#onError(error);
    }
  }
}

function truncate(body: string): string {
  const bytes = Buffer.from(body, "utf8");
  return bytes.length <= MAX_BODY_BYTES ? body : bytes.subarray(-MAX_BODY_BYTES).toString("utf8");
}
