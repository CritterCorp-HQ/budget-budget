/**
 * Reports import runs to a Healthchecks instance (https://healthchecks.io or
 * self-hosted) via its Pings API: https://healthchecks.io/docs/http_api/
 *
 * The ping URL is either `<base>/<uuid>` or `<base>/<ping-key>/<slug>`; both
 * accept the same suffixes, so we treat it as opaque.
 *
 * The URL is entered by users, so the server must not be tricked into talking to its own
 * network (SSRF, issue #67): `network-guard.ts` decides which addresses are allowed and
 * `transport.ts` enforces it when connecting. Details: docs/integrations/healthchecks.md.
 *
 * Pinging must never break an import, so failures are swallowed and reported through `onError`
 * (without the URL: it contains the secret of the check).
 */
import { inspectPingUrl, type PingPolicy } from "./network-guard.ts";
import {
  guardedLookup,
  isAddressNotAllowed,
  nodeTransport,
  type PingTransport,
  type Resolver,
  resolveAllowed,
  systemResolver,
} from "./transport.ts";

/** Healthchecks stores at most 100 kB of a ping body by default. */
const MAX_BODY_BYTES = 100_000;
const DEFAULT_TIMEOUT_MS = 10_000;

/** The injectable parts: DNS, the HTTP request and the deadline. */
export interface HealthchecksDeps {
  transport?: PingTransport | undefined;
  resolve?: Resolver | undefined;
  /** Deadline of a single ping, and how long a failed test ping takes. */
  timeoutMs?: number | undefined;
}

/**
 * What came of a ping: Healthchecks accepted it (`ok`), it could not be delivered (`failed`), or
 * the address is not allowed and nothing was sent (`rejected`). This is all that ever leaves the
 * server about a ping.
 */
export type PingOutcome = "ok" | "failed" | "rejected";

/** What `onError` receives for logging; deliberately free of URL, host and error texts. */
export interface PingFailure {
  outcome: "failed" | "rejected";
  reason: "address_not_allowed" | "http_status" | "timeout" | "network";
  /** HTTP status when Healthchecks answered with an error. */
  status?: number;
  /** Node error code such as `ECONNREFUSED`. */
  code?: string;
}

export interface HealthcheckPingerOptions extends HealthchecksDeps {
  /** What the instance owner allows; read again for every ping. */
  policy: () => PingPolicy | Promise<PingPolicy>;
  onError?: (failure: PingFailure) => void;
}

export class HealthcheckPinger {
  readonly #pingUrl: string;
  readonly #options: HealthcheckPingerOptions;

  constructor(pingUrl: string, options: HealthcheckPingerOptions) {
    this.#pingUrl = pingUrl;
    this.#options = options;
  }

  /** Signals the start of a run so Healthchecks can measure its duration. */
  start(runId: string): Promise<PingOutcome> {
    return this.#ping("/start", runId);
  }

  success(runId: string, log?: string): Promise<PingOutcome> {
    return this.#ping("", runId, log);
  }

  fail(runId: string, log?: string): Promise<PingOutcome> {
    return this.#ping("/fail", runId, log);
  }

  /** Attaches information to the check without changing its state. */
  log(runId: string, log: string): Promise<PingOutcome> {
    return this.#ping("/log", runId, log);
  }

  /** Never throws. */
  async #ping(suffix: string, runId: string, body?: string): Promise<PingOutcome> {
    const { onError, timeoutMs = DEFAULT_TIMEOUT_MS } = this.#options;
    const resolve = this.#options.resolve ?? systemResolver;
    const transport = this.#options.transport ?? nodeTransport;
    const report = (failure: PingFailure): PingOutcome => {
      try {
        onError?.(failure);
      } catch {
        // Logging must not break an import either.
      }
      return failure.outcome;
    };
    try {
      const policy = await this.#options.policy();
      const inspected = inspectPingUrl(this.#pingUrl, policy);
      if (inspected.kind !== "ok") {
        return report({ outcome: "rejected", reason: "address_not_allowed" });
      }
      const url = new URL(inspected.url);
      url.pathname = url.pathname.replace(/\/+$/, "") + suffix;
      url.searchParams.set("rid", runId);
      const { status } = await transport({
        url,
        body: body === undefined ? undefined : truncate(body),
        timeoutMs,
        lookup: guardedLookup(resolve, policy, inspected.hostAllowed),
      });
      if (status >= 200 && status < 300) return "ok";
      return report({ outcome: "failed", reason: "http_status", status });
    } catch (error) {
      if (isAddressNotAllowed(error)) {
        return report({ outcome: "rejected", reason: "address_not_allowed" });
      }
      const code = (error as { code?: unknown } | null)?.code;
      const name = (error as { name?: unknown } | null)?.name;
      return report({
        outcome: "failed",
        reason: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network",
        ...(typeof code === "string" && /^[A-Z0-9_]+$/.test(code) && { code }),
      });
    }
  }
}

/**
 * Checks a ping URL when it is saved: everything `inspectPingUrl` checks, plus the addresses the
 * host name resolves to right now (all of them). A name that does not resolve counts as rejected:
 * the answer must not reveal whether an internal name exists. The same checks run again before
 * every ping, because DNS and the allowlist can change.
 */
export async function checkPingUrl(
  raw: string,
  policy: PingPolicy,
  resolve: Resolver = systemResolver,
): Promise<"ok" | "invalid" | "rejected"> {
  const inspected = inspectPingUrl(raw, policy);
  if (inspected.kind !== "ok") return inspected.kind;
  if (inspected.literal) return "ok"; // an address in the URL: checked above, no DNS involved
  try {
    await resolveAllowed(inspected.url.hostname, resolve, policy, inspected.hostAllowed);
    return "ok";
  } catch {
    return "rejected";
  }
}

/**
 * A test ping that answers only `ok`, `failed` or `rejected`. A failure takes as long as the
 * deadline, whatever went wrong (refused, silent, bad status), so timing does not tell apart
 * what is behind an allowed address.
 */
export async function testPing(
  pinger: HealthcheckPinger,
  runId: string,
  body: string,
  { timeoutMs = DEFAULT_TIMEOUT_MS }: HealthchecksDeps = {},
): Promise<PingOutcome> {
  const started = Date.now();
  const outcome = await pinger.success(runId, body);
  if (outcome === "failed") {
    const remaining = timeoutMs - (Date.now() - started);
    if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  }
  return outcome;
}

function truncate(body: string): string {
  const bytes = Buffer.from(body, "utf8");
  return bytes.length <= MAX_BODY_BYTES ? body : bytes.subarray(-MAX_BODY_BYTES).toString("utf8");
}
