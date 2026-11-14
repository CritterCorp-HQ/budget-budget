import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { EnableBankingClient, EnableBankingError } from "./client.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const credentials = {
  applicationId: "app-id",
  privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("EnableBankingClient", () => {
  it("follows continuation keys when fetching transactions", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ transactions: [{ entry_reference: "a" }], continuation_key: "next" }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ transactions: [{ entry_reference: "b" }], continuation_key: null }),
      );
    const client = new EnableBankingClient(credentials, { fetch });

    const refs: unknown[] = [];
    for await (const tx of client.getTransactions("acc-1", { dateFrom: "2026-11-01" })) {
      refs.push(tx.entry_reference);
    }

    expect(refs).toEqual(["a", "b"]);
    const [firstUrl] = fetch.mock.calls[0] ?? [];
    const [secondUrl] = fetch.mock.calls[1] ?? [];
    expect(String(firstUrl)).toBe(
      "https://api.enablebanking.com/accounts/acc-1/transactions?date_from=2026-11-01",
    );
    expect(String(secondUrl)).toContain("continuation_key=next");
  });

  it("sends PSU headers on account requests when the user is present", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(jsonResponse({ transactions: [] }))
      .mockResolvedValueOnce(jsonResponse({ balances: [] }));
    const client = new EnableBankingClient(credentials, { fetch });
    const psu = { ipAddress: "203.0.113.7", userAgent: "Mozilla/5.0" };
    for await (const _ of client.getTransactions("acc-1", { psu })) {
      // drain
    }
    await client.getBalances("acc-1", { psu });
    for (const call of fetch.mock.calls) {
      const headers = call[1]?.headers as Record<string, string>;
      expect(headers["Psu-Ip-Address"]).toBe("203.0.113.7");
      expect(headers["Psu-User-Agent"]).toBe("Mozilla/5.0");
    }
  });

  it("sends a bearer token", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(jsonResponse({ aspsps: [] }));
    await new EnableBankingClient(credentials, { fetch }).listAspsps("DE");

    const headers = fetch.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toMatch(/^Bearer ey/);
  });

  it("flags expired consents as requiring re-authorization", async () => {
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(jsonResponse({ error: "EXPIRED_SESSION" }, 401));
    const error = await new EnableBankingClient(credentials, { fetch })
      .getBalances("acc-1")
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(EnableBankingError);
    expect((error as EnableBankingError).requiresReauthorization).toBe(true);
  });
});
