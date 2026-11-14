import { type ApplicationCredentials, createApiToken } from "./jwt.ts";
import type {
  ApplicationInfo,
  Aspsp,
  Balance,
  CreateSessionResponse,
  StartAuthorizationRequest,
  StartAuthorizationResponse,
  Transaction,
  TransactionsPage,
} from "./types.ts";

export const ENABLE_BANKING_API = "https://api.enablebanking.com";

export class EnableBankingError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown) {
    super(`Enable Banking API responded with ${status}`);
    this.name = "EnableBankingError";
    this.status = status;
    this.body = body;
  }

  /**
   * The consent behind a session is gone (expired or revoked) — the user has to re-authorize.
   * TODO: refine against real error payloads once we have a linked account to test with.
   */
  get requiresReauthorization(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

export class EnableBankingClient {
  readonly #credentials: ApplicationCredentials;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;

  constructor(
    credentials: ApplicationCredentials,
    { baseUrl = ENABLE_BANKING_API, fetch: fetchImpl = fetch } = {},
  ) {
    this.#credentials = credentials;
    this.#baseUrl = baseUrl;
    this.#fetch = fetchImpl;
  }

  /** The application behind the credentials; also the cheapest way to check that they work. */
  getApplication(): Promise<ApplicationInfo> {
    return this.#request("GET", "/application");
  }

  async listAspsps(country: string): Promise<Aspsp[]> {
    const { aspsps } = await this.#request<{ aspsps: Aspsp[] }>("GET", "/aspsps", {
      query: { country, psu_type: "personal" },
    });
    return aspsps;
  }

  /** Step 1 of linking (and of re-authorizing): returns the bank URL to send the user to. */
  startAuthorization(body: StartAuthorizationRequest): Promise<StartAuthorizationResponse> {
    return this.#request("POST", "/auth", { body });
  }

  /** Step 2: exchange the `code` from the redirect for a session with account access. */
  createSession(code: string): Promise<CreateSessionResponse> {
    return this.#request("POST", "/sessions", { body: { code } });
  }

  /** Revokes the consent at the bank where possible. */
  async deleteSession(sessionId: string): Promise<void> {
    await this.#request("DELETE", `/sessions/${encodeURIComponent(sessionId)}`);
  }

  async getBalances(accountUid: string): Promise<Balance[]> {
    const { balances } = await this.#request<{ balances: Balance[] }>(
      "GET",
      `/accounts/${encodeURIComponent(accountUid)}/balances`,
    );
    return balances;
  }

  /** Yields all transactions in the date range, following continuation keys. */
  async *getTransactions(
    accountUid: string,
    { dateFrom, dateTo }: { dateFrom?: string; dateTo?: string } = {},
  ): AsyncGenerator<Transaction> {
    let continuationKey: string | undefined;
    do {
      const page: TransactionsPage = await this.#request(
        "GET",
        `/accounts/${encodeURIComponent(accountUid)}/transactions`,
        {
          query: { date_from: dateFrom, date_to: dateTo, continuation_key: continuationKey },
        },
      );
      yield* page.transactions;
      continuationKey = page.continuation_key || undefined;
    } while (continuationKey);
  }

  async #request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    { query, body }: { query?: Record<string, string | undefined>; body?: unknown } = {},
  ): Promise<T> {
    const url = new URL(path, this.#baseUrl);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${createApiToken(this.#credentials)}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const response = await this.#fetch(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const parsed: unknown = text ? JSON.parse(text) : undefined;
    if (!response.ok) {
      throw new EnableBankingError(response.status, parsed);
    }
    return parsed as T;
  }
}
