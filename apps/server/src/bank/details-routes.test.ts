import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { transactions } from "../db/schema.ts";
import type { Transaction } from "../integrations/enable-banking/types.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

const raw: Transaction = {
  entry_reference: "x",
  transaction_amount: { currency: "EUR", amount: "5" },
  credit_debit_indicator: "DBIT",
  status: "BOOK",
  booking_date: "2026-03-01",
  creditor: { name: "Sportverein e.V." },
  creditor_account: { iban: "DE89370400440532013000" },
  remittance_information: ["EREF+ 4711 MREF+ M-1 CRED+ DE98ZZZ09999999999", "SVWZ+ Beitrag"],
};

async function setup() {
  const w = await createWorld(database);
  const accountId = (
    await json<{ id: string }>(
      await w.owner.post(`/workspaces/${w.home}/accounts`, { name: "Giro", type: "checking" }),
    )
  ).id;
  const [imported, manual] = await database.db
    .insert(transactions)
    .values([
      { accountId, date: "2026-03-01", amount: -500, importId: "x", importData: raw },
      { accountId, date: "2026-03-01", amount: -500 },
    ])
    .returning({ id: transactions.id });
  return { w, imported: imported?.id as string, manual: manual?.id as string };
}

describe("GET …/transactions/:id/bank-details", () => {
  it("returns the parsed details, counterparty and the original text", async () => {
    const { w, imported } = await setup();
    const res = await w.viewer.get(`/workspaces/${w.home}/transactions/${imported}/bank-details`);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({
      purpose: "Beitrag",
      details: {
        endToEndReference: "4711",
        mandateReference: "M-1",
        creditorId: "DE98ZZZ09999999999",
        iban: "DE89370400440532013000",
      },
      extra: [],
      counterparty: { name: "Sportverein e.V.", iban: "DE89370400440532013000" },
      original: "EREF+ 4711 MREF+ M-1 CRED+ DE98ZZZ09999999999 SVWZ+ Beitrag",
    });
  });

  it("is 404 for manual, foreign and malformed ids", async () => {
    const { w, imported, manual } = await setup();
    expect(
      (await w.owner.get(`/workspaces/${w.home}/transactions/${manual}/bank-details`)).status,
    ).toBe(404);
    expect(
      (await w.owner.get(`/workspaces/${w.other}/transactions/${imported}/bank-details`)).status,
    ).toBe(404);
    expect((await w.owner.get(`/workspaces/${w.home}/transactions/nope/bank-details`)).status).toBe(
      404,
    );
  });

  it("is closed to non-members", async () => {
    const { w, imported } = await setup();
    const res = await w.outsider.get(`/workspaces/${w.home}/transactions/${imported}/bank-details`);
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});
