import { type ApplicationCredentials, createApiToken } from "./jwt.ts";
import type {
  ApplicationInfo,
  Aspsp,
  Balance,
  CreateSessionResponse,
  PsuContext,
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

  async getBalances(
    accountUid: string,
    { psu }: { psu?: PsuContext | undefined } = {},
  ): Promise<Balance[]> {
    const { balances } = await this.#request<{ balances: Balance[] }>(
      "GET",
      `/accounts/${encodeURIComponent(accountUid)}/balances`,
      { headers: psuHeaders(psu) },
    );
    return balances;
  }

  /** Yields all transactions in the date range, following continuation keys. */
  async *getTransactions(
    accountUid: string,
    {
      dateFrom,
      dateTo,
      status,
      psu,
    }: {
      dateFrom?: string | undefined;
      dateTo?: string | undefined;
      /** Only transactions with this status (`transaction_status`); without it the bank's default. */
      status?: Transaction["status"] | undefined;
      psu?: PsuContext | undefined;
    } = {},
  ): AsyncGenerator<Transaction> {
    let continuationKey: string | undefined;
    do {
      const page: TransactionsPage = await this.#request(
        "GET",
        `/accounts/${encodeURIComponent(accountUid)}/transactions`,
        {
          query: {
            date_from: dateFrom,
            date_to: dateTo,
            transaction_status: status,
            continuation_key: continuationKey,
          },
          headers: psuHeaders(psu),
        },
      );
      yield* page.transactions;
      continuationKey = page.continuation_key || undefined;
    } while (continuationKey);
  }

  async #request<T>(
    method: "GET" | "POST" | "DELETE",
    path: string,
    {
      query,
      body,
      headers: extraHeaders,
    }: {
      query?: Record<string, string | undefined>;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ): Promise<T> {
    const url = new URL(path, this.#baseUrl);
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    const headers: Record<string, string> = {
      Authorization: `Bearer ${createApiToken(this.#credentials)}`,
      Accept: "application/json",
      ...extraHeaders,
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

/**
 * Headers that mark a request as made with the user present (PSD2: such requests don't count
 * towards the unattended-access limit of the bank).
 */
function psuHeaders(psu: PsuContext | undefined): Record<string, string> {
  const headers: Record<string, string> = {};
  if (psu?.ipAddress) headers["Psu-Ip-Address"] = psu.ipAddress;
  if (psu?.userAgent) headers["Psu-User-Agent"] = psu.userAgent;
  return headers;
}
