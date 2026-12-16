import { TAG_COLORS } from "@budget-budget/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { transactions } from "../db/schema.ts";
import { createTestDatabase } from "../test/harness.ts";
import { createWorld, json, type World } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

interface Tag {
  id: string;
  name: string;
  color: string;
  count: number;
}
interface Row {
  id: string;
  approved: boolean;
  cleared: string;
  tags: { id: string; name: string; color: string }[];
}

const tagPath = (workspaceId: string, suffix = "") => `/workspaces/${workspaceId}/tags${suffix}`;

async function createTag(w: World, name: string, workspaceId = w.home, color?: string) {
  const res = await w.owner.post(tagPath(workspaceId), color ? { name, color } : { name });
  expect(res.status).toBe(201);
  return json<Tag>(res);
}

async function account(w: World, workspaceId = w.home, type = "checking", name = "Giro") {
  const res = await w.owner.post(`/workspaces/${workspaceId}/accounts`, { name, type });
  return (await json<{ id: string }>(res)).id;
}

async function addTransaction(
  w: World,
  workspaceId: string,
  accountId: string,
  body: Record<string, unknown> = {},
) {
  const res = await w.owner.post(`/workspaces/${workspaceId}/transactions`, {
    accountId,
    date: "2026-03-01",
    amount: -100,
    ...body,
  });
  expect(res.status).toBe(201);
  return json<Row>(res);
}

const setTags = (w: World, transactionId: string, tagIds: string[], workspaceId = w.home) =>
  w.owner.put(`/workspaces/${workspaceId}/transactions/${transactionId}/tags`, { tagIds });

const list = async (w: World, query = "") =>
  (
    await json<{ transactions: Row[] }>(
      await w.owner.get(`/workspaces/${w.home}/transactions${query}`),
    )
  ).transactions;

describe("managing tags", () => {
  it("creates tags with a trimmed name and lists them alphabetically with their usage", async () => {
    const w = await createWorld(database);
    await createTag(w, "  zebra ", w.home, "#FA5252");
    const urlaub = await createTag(w, "Urlaub");
    await createTag(w, "apfel");
    const tx = await addTransaction(w, w.home, await account(w));
    expect((await setTags(w, tx.id, [urlaub.id])).status).toBe(200);

    const { tags } = await json<{ tags: Tag[] }>(await w.owner.get(tagPath(w.home)));
    expect(tags.map((t) => [t.name, t.count])).toEqual([
      ["apfel", 0],
      ["Urlaub", 1],
      ["zebra", 0],
    ]);
    // Colours are stored as lower-case hex.
    expect(tags[2]?.color).toBe("#fa5252");
  });

  it("gives a new tag a random colour from the 12 Mantine colours", async () => {
    const w = await createWorld(database);
    for (let i = 0; i < 5; i++) {
      expect(TAG_COLORS).toContain((await createTag(w, `tag ${i}`)).color);
    }
  });

  it("validates name and colour", async () => {
    const w = await createWorld(database);
    const post = (body: unknown) => w.owner.post(tagPath(w.home), body);
    expect((await post({ name: "   " })).status).toBe(400);
    expect((await post({ name: "x".repeat(41) })).status).toBe(400);
    expect((await post({ name: "x".repeat(40) })).status).toBe(201);
    expect((await post({ name: "a", color: "red" })).status).toBe(400);
    expect((await post({ name: "a", color: "#fff" })).status).toBe(400);
    expect((await post({ name: "a", color: "#fff", extra: 1 })).status).toBe(400);
    // Duplicate colours are fine.
    expect((await post({ name: "b", color: "#228be6" })).status).toBe(201);
    expect((await post({ name: "c", color: "#228be6" })).status).toBe(201);
  });

  it("keeps names unique per budget, ignoring case", async () => {
    const w = await createWorld(database);
    await createTag(w, "Urlaub");
    expect((await w.owner.post(tagPath(w.home), { name: "urlaub" })).status).toBe(409);
    // Another budget may have the same name.
    await createTag(w, "Urlaub", w.other);

    const steuer = await createTag(w, "Steuer");
    expect((await w.owner.patch(tagPath(w.home, `/${steuer.id}`), { name: "URLAUB" })).status).toBe(
      409,
    );
  });

  it("renames and recolours, also just the case of the own name", async () => {
    const w = await createWorld(database);
    const tag = await createTag(w, "urlaub", w.home, "#fa5252");
    const path = tagPath(w.home, `/${tag.id}`);
    expect(await json(await w.owner.patch(path, { name: " Urlaub " }))).toMatchObject({
      name: "Urlaub",
      color: "#fa5252",
    });
    expect(await json(await w.owner.patch(path, { color: "#12B886" }))).toMatchObject({
      name: "Urlaub",
      color: "#12b886",
    });
    expect((await w.owner.patch(path, {})).status).toBe(400);
    expect((await w.owner.patch(path, { name: "" })).status).toBe(400);
  });

  it("deletes a tag from all its transactions, and links go with a deleted transaction", async () => {
    const w = await createWorld(database);
    const acc = await account(w);
    const tag = await createTag(w, "Urlaub");
    const a = await addTransaction(w, w.home, acc);
    const b = await addTransaction(w, w.home, acc);
    await setTags(w, a.id, [tag.id]);
    await setTags(w, b.id, [tag.id]);
    expect((await json<{ tags: Tag[] }>(await w.owner.get(tagPath(w.home)))).tags[0]?.count).toBe(
      2,
    );

    // Deleting a transaction drops its links.
    expect((await w.owner.delete(`/workspaces/${w.home}/transactions/${a.id}`)).status).toBe(204);
    expect((await json<{ tags: Tag[] }>(await w.owner.get(tagPath(w.home)))).tags[0]?.count).toBe(
      1,
    );

    expect((await w.owner.delete(tagPath(w.home, `/${tag.id}`))).status).toBe(204);
    expect((await list(w))[0]?.tags).toEqual([]);
    expect((await w.owner.delete(tagPath(w.home, `/${tag.id}`))).status).toBe(404);
    expect((await w.owner.delete(tagPath(w.home, "/not-a-uuid"))).status).toBe(404);
  });
});

describe("tag permissions and budget scoping", () => {
  it("lets editors write and viewers only read", async () => {
    const w = await createWorld(database);
    const tag = await createTag(w, "Urlaub");
    const tx = await addTransaction(w, w.home, await account(w));
    await setTags(w, tx.id, [tag.id]);

    const viewerTags = await json<{ tags: Tag[] }>(await w.viewer.get(tagPath(w.home)));
    expect(viewerTags.tags).toHaveLength(1);
    const viewerList = await json<{ transactions: Row[] }>(
      await w.viewer.get(`/workspaces/${w.home}/transactions?tags=${tag.id}`),
    );
    expect(viewerList.transactions.map((t) => t.id)).toEqual([tx.id]);
    expect(viewerList.transactions[0]?.tags[0]?.name).toBe("Urlaub");

    expect((await w.viewer.post(tagPath(w.home), { name: "x" })).status).toBe(403);
    expect((await w.viewer.patch(tagPath(w.home, `/${tag.id}`), { name: "x" })).status).toBe(403);
    expect((await w.viewer.delete(tagPath(w.home, `/${tag.id}`))).status).toBe(403);
    expect(
      (await w.viewer.put(`/workspaces/${w.home}/transactions/${tx.id}/tags`, { tagIds: [] }))
        .status,
    ).toBe(403);
    // Nothing changed.
    expect((await list(w))[0]?.tags.map((t) => t.name)).toEqual(["Urlaub"]);

    expect((await w.editor.post(tagPath(w.home), { name: "Reise" })).status).toBe(201);
    expect(
      (
        await w.editor.put(`/workspaces/${w.home}/transactions/${tx.id}/tags`, {
          tagIds: [tag.id],
        })
      ).status,
    ).toBe(200);
    expect((await w.editor.delete(tagPath(w.home, `/${tag.id}`))).status).toBe(204);
  });

  it("keeps tags of other workspaces out of reach", async () => {
    const w = await createWorld(database);
    const mine = await createTag(w, "Urlaub");
    const foreign = await createTag(w, "Fremd", w.other);
    const tx = await addTransaction(w, w.home, await account(w));
    const foreignTx = await addTransaction(w, w.other, await account(w, w.other));

    // A foreign tag cannot be attached, not even next to a valid one; nothing is written.
    const res = await setTags(w, tx.id, [mine.id, foreign.id]);
    expect(res.status).toBe(400);
    expect(await json(res)).toMatchObject({ error: "invalid_reference", field: "tagIds" });
    expect((await list(w))[0]?.tags).toEqual([]);

    // A foreign transaction does not exist from here.
    expect((await setTags(w, foreignTx.id, [mine.id])).status).toBe(404);

    // Foreign tags are neither listed, changeable nor deletable through this budget.
    const { tags } = await json<{ tags: Tag[] }>(await w.owner.get(tagPath(w.home)));
    expect(tags.map((t) => t.name)).toEqual(["Urlaub"]);
    expect((await w.owner.patch(tagPath(w.home, `/${foreign.id}`), { name: "x" })).status).toBe(
      404,
    );
    expect((await w.owner.delete(tagPath(w.home, `/${foreign.id}`))).status).toBe(404);

    // A foreign member sees nothing of this budget.
    expect((await w.outsider.get(tagPath(w.home))).status).toBe(404);
    // Filtering by a foreign tag matches nothing.
    expect(await list(w, `?tags=${foreign.id}`)).toEqual([]);
  });
});

describe("setting a transaction's tags", () => {
  it("replaces the set, ignores duplicates and returns the tags alphabetically", async () => {
    const w = await createWorld(database);
    const [b, a, c] = [
      await createTag(w, "banana"),
      await createTag(w, "Apple"),
      await createTag(w, "cherry"),
    ];
    const tx = await addTransaction(w, w.home, await account(w));

    const res = await setTags(w, tx.id, [b.id, a.id, b.id]);
    expect((await json<{ tags: { name: string }[] }>(res)).tags.map((t) => t.name)).toEqual([
      "Apple",
      "banana",
    ]);
    await setTags(w, tx.id, [c.id]);
    expect((await list(w))[0]?.tags.map((t) => t.name)).toEqual(["cherry"]);
    expect((await json<{ tags: unknown[] }>(await setTags(w, tx.id, []))).tags).toEqual([]);
    expect((await list(w))[0]?.tags).toEqual([]);

    expect((await w.owner.put(`/workspaces/${w.home}/transactions/${tx.id}/tags`, {})).status).toBe(
      400,
    );
    expect((await setTags(w, "00000000-0000-4000-8000-000000000000", [])).status).toBe(404);
  });

  it("does not approve a transaction that is to review", async () => {
    const w = await createWorld(database);
    const tag = await createTag(w, "Urlaub");
    const tx = await addTransaction(w, w.home, await account(w));
    await database.db
      .update(transactions)
      .set({ approved: false })
      .where(eq(transactions.id, tx.id));

    expect((await setTags(w, tx.id, [tag.id])).status).toBe(200);
    const [row] = await list(w);
    expect(row).toMatchObject({ approved: false });
    expect(
      (
        await json<{ count: number }>(
          await w.owner.get(`/workspaces/${w.home}/transactions/review-count`),
        )
      ).count,
    ).toBe(1);

    // The normal update, in contrast, does approve.
    await w.owner.patch(`/workspaces/${w.home}/transactions/${tx.id}`, { memo: "x" });
    expect((await list(w))[0]).toMatchObject({ approved: true });
  });

  it("does not need unlockReconciled", async () => {
    const w = await createWorld(database);
    const tag = await createTag(w, "erstattungsfähig");
    const tx = await addTransaction(w, w.home, await account(w));
    await database.client.query("update transactions set cleared = 'reconciled'");

    expect((await setTags(w, tx.id, [tag.id])).status).toBe(200);
    expect((await list(w))[0]).toMatchObject({
      cleared: "reconciled",
      tags: [{ name: "erstattungsfähig" }],
    });
    expect((await setTags(w, tx.id, [])).status).toBe(200);
    expect((await list(w))[0]?.tags).toEqual([]);
  });

  it("gives each half of a transfer its own tags", async () => {
    const w = await createWorld(database);
    const tag = await createTag(w, "Umbuchung");
    const checking = await account(w);
    const savings = await account(w, w.home, "savings", "Tagesgeld");
    const half = await addTransaction(w, w.home, checking, { transferAccountId: savings });
    await setTags(w, half.id, [tag.id]);

    const rows = await list(w);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === half.id)?.tags).toHaveLength(1);
    expect(rows.find((r) => r.id !== half.id)?.tags).toEqual([]);
  });

  it("leaves tags alone when the transaction itself is edited", async () => {
    const w = await createWorld(database);
    const tag = await createTag(w, "Urlaub");
    const tx = await addTransaction(w, w.home, await account(w));
    await setTags(w, tx.id, [tag.id]);
    const res = await w.owner.patch(`/workspaces/${w.home}/transactions/${tx.id}`, {
      memo: "neu",
      amount: -500,
    });
    expect((await json<Row>(res)).tags.map((t) => t.name)).toEqual(["Urlaub"]);
  });
});

describe("listing and searching with tags", () => {
  async function fixture() {
    const w = await createWorld(database);
    const checking = await account(w);
    const savings = await account(w, w.home, "savings", "Tagesgeld");
    const [urlaub, steuer, other] = [
      await createTag(w, "Urlaub"),
      await createTag(w, "Steuer: Werbungskosten"),
      await createTag(w, "ungenutzt"),
    ];
    const a = await addTransaction(w, w.home, checking, { payeeName: "Hotel", date: "2026-03-03" });
    const b = await addTransaction(w, w.home, checking, { memo: "Flug", date: "2026-03-02" });
    const c = await addTransaction(w, w.home, savings, { memo: "Sonst", date: "2026-03-01" });
    await setTags(w, a.id, [urlaub.id]);
    await setTags(w, b.id, [urlaub.id, steuer.id]);
    return { w, checking, savings, urlaub, steuer, other, a, b, c };
  }

  it("filters by tags with OR and combines them with the other filters by AND", async () => {
    const { w, checking, savings, urlaub, steuer, other, a, b, c } = await fixture();
    const ids = async (query: string) => (await list(w, query)).map((t) => t.id);

    expect(await ids(`?tags=${urlaub.id}`)).toEqual([a.id, b.id]);
    expect(await ids(`?tags=${steuer.id}`)).toEqual([b.id]);
    expect(await ids(`?tags=${steuer.id},${urlaub.id}`)).toEqual([a.id, b.id]);
    expect(await ids(`?tags=${other.id}`)).toEqual([]);
    expect(await ids(`?tags=${other.id},${steuer.id}`)).toEqual([b.id]);
    expect(await ids("?tags=")).toEqual([a.id, b.id, c.id]);

    expect(await ids(`?tags=${urlaub.id}&q=flug`)).toEqual([b.id]);
    expect(await ids(`?tags=${urlaub.id}&q=hotel`)).toEqual([a.id]);
    expect(await ids(`?tags=${urlaub.id}&accountId=${checking}`)).toEqual([a.id, b.id]);
    expect(await ids(`?tags=${urlaub.id}&accountId=${savings}`)).toEqual([]);
    // Uncategorized on-budget transactions are "to review".
    expect(await ids(`?tags=${steuer.id}&review=true`)).toEqual([b.id]);
    expect(await ids(`?tags=${other.id}&review=true`)).toEqual([]);

    expect((await w.owner.get(`/workspaces/${w.home}/transactions?tags=nope`)).status).toBe(400);
  });

  it("matches tag names in the free-text search", async () => {
    const { w, a, b } = await fixture();
    const ids = async (query: string) => (await list(w, query)).map((t) => t.id);
    expect(await ids("?q=urlaub")).toEqual([a.id, b.id]);
    expect(await ids("?q=werbungs")).toEqual([b.id]);
    expect(await ids("?q=ungenutzt")).toEqual([]);
  });

  it("pages with a tag filter", async () => {
    const { w, urlaub, a, b } = await fixture();
    const first = await json<{ transactions: Row[]; nextCursor: string | null }>(
      await w.owner.get(`/workspaces/${w.home}/transactions?tags=${urlaub.id}&limit=1`),
    );
    expect(first.transactions.map((t) => t.id)).toEqual([a.id]);
    const second = await json<{ transactions: Row[] }>(
      await w.owner.get(
        `/workspaces/${w.home}/transactions?tags=${urlaub.id}&limit=1&cursor=${first.nextCursor}`,
      ),
    );
    expect(second.transactions.map((t) => t.id)).toEqual([b.id]);
  });
});
