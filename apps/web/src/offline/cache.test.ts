import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearUserCache,
  forgetUser,
  getLastUser,
  keepOffline,
  persisted,
  readCache,
  setCurrentUser,
} from "./cache.ts";
import { closeDb } from "./db.ts";

const key = ["workspaces", "b1", "accounts", { includeClosed: true }];
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

beforeEach(async () => {
  await closeDb();
  globalThis.indexedDB = new IDBFactory();
  forgetUser();
});

describe("read cache", () => {
  it("answers from the saved copy when the server can't be reached", async () => {
    setCurrentUser("u1");
    const online = await persisted(key, async () => ({ accounts: ["Giro"] }));
    expect(online).toEqual({ accounts: ["Giro"] });

    // The write is not awaited by the query; give it a moment, as the next offline start would.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await persisted(key, offline)).toEqual({ accounts: ["Giro"] });
  });

  it("treats a gateway error like a lost connection", async () => {
    setCurrentUser("u1");
    await persisted(key, async () => 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const unavailable = () => Promise.reject(Object.assign(new Error("HTTP 502"), { status: 502 }));
    expect(await persisted(key, unavailable)).toBe(1);
  });

  it("passes on every other error and never serves stale data for it", async () => {
    setCurrentUser("u1");
    await persisted(key, async () => 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const forbidden = () => Promise.reject(Object.assign(new Error("HTTP 403"), { status: 403 }));
    await expect(persisted(key, forbidden)).rejects.toThrow("HTTP 403");
  });

  it("fails as before when offline and nothing was saved yet", async () => {
    setCurrentUser("u1");
    await expect(persisted(key, offline)).rejects.toBeInstanceOf(TypeError);
  });

  it("keeps the data of each user apart", async () => {
    setCurrentUser("u1");
    await persisted(key, async () => "of u1");
    await new Promise((resolve) => setTimeout(resolve, 20));
    setCurrentUser("u2");
    await expect(persisted(key, offline)).rejects.toBeInstanceOf(TypeError);
  });

  it("does not save anything without a signed-in user", async () => {
    const value = await persisted(key, async () => "anonymous");
    expect(value).toBe("anonymous");
    await new Promise((resolve) => setTimeout(resolve, 20));
    setCurrentUser("u1");
    await expect(persisted(key, offline)).rejects.toBeInstanceOf(TypeError);
  });

  it("deletes everything of a user on sign-out, and only theirs", async () => {
    setCurrentUser("u1");
    await persisted(key, async () => "of u1");
    setCurrentUser("u2");
    await persisted(key, async () => "of u2");
    await new Promise((resolve) => setTimeout(resolve, 20));

    await clearUserCache("u1");
    setCurrentUser("u1");
    await expect(persisted(key, offline)).rejects.toBeInstanceOf(TypeError);
    setCurrentUser("u2");
    expect(await persisted(key, offline)).toBe("of u2");
  });
});

describe("session copy", () => {
  it("serves the last known session offline, belonging to its user", async () => {
    const me = { user: { id: "u1", name: "Olga" }, budgets: [] };
    await keepOffline(
      "me",
      async () => me,
      (data) => data.user.id,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await keepOffline("me", offline, (data: typeof me) => data.user.id)).toEqual(me);

    await clearUserCache("u1");
    expect(await readCache("me")).toBeUndefined();
  });

  it("does not keep 'nobody is signed in'", async () => {
    await keepOffline("me", async () => null as { user: { id: string } } | null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await readCache("me")).toBeUndefined();
  });

  it("remembers the last user until sign-out", () => {
    setCurrentUser("u1");
    setCurrentUser(null);
    expect(getLastUser()).toBe("u1");
    forgetUser();
    expect(getLastUser()).toBeNull();
  });
});
