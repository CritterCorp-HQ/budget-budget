import { describe, expect, it } from "vitest";
import { type DebtInput, resolveDebt } from "./debt.ts";

const links = [{ categoryId: "debt", accountId: "loan" }];
const base: DebtInput = {
  categoryId: null,
  categoryChanged: false,
  transferAccountId: null,
  transferChanged: false,
};
const resolve = (input: Partial<DebtInput>) => resolveDebt({ ...base, ...input }, links);

describe("resolveDebt", () => {
  it("leaves transactions without any debt involvement alone", () => {
    expect(resolve({})).toEqual({ ok: true, categoryId: null, transferAccountId: null });
    expect(resolve({ categoryId: "food", categoryChanged: true })).toEqual({
      ok: true,
      categoryId: "food",
      transferAccountId: null,
    });
    expect(resolve({ transferAccountId: "savings", transferChanged: true })).toEqual({
      ok: true,
      categoryId: null,
      transferAccountId: "savings",
    });
    expect(resolveDebt({ ...base, categoryId: "debt", categoryChanged: true }, [])).toEqual({
      ok: true,
      categoryId: "debt",
      transferAccountId: null,
    });
  });

  it("turns a transaction into a transfer when the debt category is named", () => {
    expect(resolve({ categoryId: "debt", categoryChanged: true })).toEqual({
      ok: true,
      categoryId: "debt",
      transferAccountId: "loan",
    });
  });

  it("retargets a transfer elsewhere when the debt category is named", () => {
    expect(
      resolve({ categoryId: "debt", categoryChanged: true, transferAccountId: "savings" }),
    ).toEqual({ ok: true, categoryId: "debt", transferAccountId: "loan" });
  });

  it("refuses the debt category together with another explicit target", () => {
    expect(
      resolve({
        categoryId: "debt",
        categoryChanged: true,
        transferAccountId: "savings",
        transferChanged: true,
      }),
    ).toEqual({ ok: false, error: "debt_category_conflict" });
    expect(
      resolve({
        categoryId: "debt",
        categoryChanged: true,
        transferAccountId: null,
        transferChanged: true,
      }),
    ).toEqual({ ok: false, error: "debt_category_conflict" });
  });

  it("accepts the debt category together with its own account", () => {
    expect(
      resolve({
        categoryId: "debt",
        categoryChanged: true,
        transferAccountId: "loan",
        transferChanged: true,
      }),
    ).toEqual({ ok: true, categoryId: "debt", transferAccountId: "loan" });
  });

  it("drops a kept debt category when the transfer is removed or moved", () => {
    expect(resolve({ categoryId: "debt", transferChanged: true })).toEqual({
      ok: true,
      categoryId: null,
      transferAccountId: null,
    });
    expect(
      resolve({
        categoryId: "debt",
        transferAccountId: "savings",
        transferChanged: true,
      }),
    ).toEqual({ ok: true, categoryId: null, transferAccountId: "savings" });
  });

  it("heals a transaction that kept the debt category without its transfer", () => {
    expect(resolve({ categoryId: "debt" })).toEqual({
      ok: true,
      categoryId: "debt",
      transferAccountId: "loan",
    });
  });

  it("gives a transfer to the debt account its category", () => {
    expect(resolve({ transferAccountId: "loan", transferChanged: true })).toEqual({
      ok: true,
      categoryId: "debt",
      transferAccountId: "loan",
    });
    // The category the transaction had is replaced, not refused, when it was only kept.
    expect(
      resolve({ categoryId: "food", transferAccountId: "loan", transferChanged: true }),
    ).toEqual({ ok: true, categoryId: "debt", transferAccountId: "loan" });
  });

  it("refuses another explicit category on a transfer to the debt account", () => {
    expect(
      resolve({
        categoryId: "food",
        categoryChanged: true,
        transferAccountId: "loan",
      }),
    ).toEqual({ ok: false, error: "debt_category_locked" });
    expect(resolve({ categoryChanged: true, transferAccountId: "loan" })).toEqual({
      ok: false,
      error: "debt_category_locked",
    });
  });

  it("moves a kept debt category along when the transfer goes to another debt account", () => {
    const two = [...links, { categoryId: "debt2", accountId: "loan2" }];
    expect(
      resolveDebt(
        { ...base, categoryId: "debt", transferAccountId: "loan2", transferChanged: true },
        two,
      ),
    ).toEqual({ ok: true, categoryId: "debt2", transferAccountId: "loan2" });
  });
});
