import { z } from "zod";
import { type YnabBudget, type YnabBudgetSummary, ynabBudget, ynabBudgetSummary } from "./types.ts";

export const YNAB_API = "https://api.ynab.com/v1";

export type YnabErrorKind =
  /** 401: the token is wrong, revoked or expired. */
  | "unauthorized"
  /** 403: the token is valid but may not do this (e.g. a subscription that ended). */
  | "forbidden"
  | "not_found"
  /** 429: YNAB allows 200 requests per hour and token. */
  | "rate_limited"
  /** Network failure, timeout, 5xx. */
  | "unavailable"
  /** A response that is not what the API documents. */
  | "bad_response";

/**
 * A failed call to YNAB. The message never contains the token or the response body (which can
 * hold financial data); `detail` is YNAB's own error text where there is one.
 */
export class YnabError extends Error {
  readonly kind: YnabErrorKind;
  readonly status: number | null;
  readonly detail: string | null;

  constructor(kind: YnabErrorKind, status: number | null, detail: string | null = null) {
    super(`YNAB request failed: ${kind}${status === null ? "" : ` (HTTP ${status})`}`);
    this.name = "YnabError";
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
}

const listResponse = z.object({
  data: z.object({
    plans: z.array(ynabBudgetSummary).optional(),
    budgets: z.array(ynabBudgetSummary).optional(),
  }),
});
const budgetResponse = z.object({
  data: z.object({ plan: ynabBudget.optional(), budget: ynabBudget.optional() }),
});

const errorBody = z.object({ error: z.object({ detail: z.string().optional() }) });

export interface YnabClientOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Per request; the full export of a big budget can take a while. */
  timeoutMs?: number;
}

/**
 * Read-only client for the YNAB API with a personal access token. The token is only ever put in
 * the `Authorization` header of the requests made here; it is not stored or logged.
 *
 * YNAB is renaming "budgets" to "plans": the spec now documents `/plans`. That is asked for first
 * and a 404 falls back to the old `/workspaces` path (so the happy path is one request).
 */
export class YnabClient {
  readonly #token: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;
  readonly #timeoutMs: number;

  constructor(token: string, options: YnabClientOptions = {}) {
    this.#token = token;
    this.#baseUrl = options.baseUrl ?? YNAB_API;
    this.#fetch = options.fetch ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? 120_000;
  }

  async listBudgets(): Promise<YnabBudgetSummary[]> {
    const body = await this.#get("", listResponse, { allowNotFound: true });
    return body ? (body.data.plans ?? body.data.budgets ?? []) : [];
  }

  /** The full export: one request (YNAB's limit is 200 per hour). */
  async getBudget(id: string): Promise<YnabBudget> {
    const body = await this.#get(`/${encodeURIComponent(id)}`, budgetResponse);
    const budget = body?.data.plan ?? body?.data.budget;
    if (!budget) throw new YnabError("bad_response", null, "no budget in response");
    return budget;
  }

  async #get<S extends z.ZodType>(
    suffix: string,
    schema: S,
    { allowNotFound = false } = {},
  ): Promise<z.output<S> | null> {
    let result = await this.#request(`plans${suffix}`);
    if (result.status === 404) result = await this.#request(`budgets${suffix}`);
    if (result.status === 404 && allowNotFound) return null;
    if (result.status < 200 || result.status >= 300) throw errorFor(result.status, result.json);
    const parsed = schema.safeParse(result.json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new YnabError("bad_response", null, `${issue?.path.join(".")}: ${issue?.message}`);
    }
    return parsed.data;
  }

  async #request(path: string): Promise<{ status: number; json: unknown }> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#baseUrl}/${path}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${this.#token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
    } catch {
      // Deliberately without the cause: nothing from the request may end up in a log.
      throw new YnabError("unavailable", null, "no response from YNAB (network error or timeout)");
    }
    let json: unknown;
    try {
      json = await response.json();
    } catch {
      if (response.ok) throw new YnabError("bad_response", response.status, "not JSON");
    }
    return { status: response.status, json };
  }
}

function errorFor(status: number, json: unknown): YnabError {
  const detail = errorBody.safeParse(json).data?.error.detail ?? null;
  if (status === 401) return new YnabError("unauthorized", status, detail);
  if (status === 403) return new YnabError("forbidden", status, detail);
  if (status === 404) return new YnabError("not_found", status, detail);
  if (status === 429) return new YnabError("rate_limited", status, detail);
  return new YnabError("unavailable", status, detail);
}
