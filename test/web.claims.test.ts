import { describe, expect, it } from "vitest";
import { claimName, LOCK_PREFIX, openTabNames } from "../src/web/claims";
import { FakeLocks } from "./helpers/fake-locks";

/** Let every promise that is ready run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("claiming a name", () => {
  it("gets a name that nobody has", async () => {
    const locks = new FakeLocks();
    const claim = await claimName(locks, "tab-aaaaaa");
    expect(claim?.name).toBe("tab-aaaaaa");
    expect(locks.held.has(`${LOCK_PREFIX}tab-aaaaaa`)).toBe(true);
  });

  it("does not get a name that is held", async () => {
    const locks = new FakeLocks();
    await claimName(locks, "tab-aaaaaa");
    expect(await claimName(locks, "tab-aaaaaa")).toBeUndefined();
  });

  it("keeps the name for as long as it is not released, however long that is", async () => {
    const locks = new FakeLocks();
    await claimName(locks, "tab-aaaaaa");
    for (let i = 0; i < 5; i++) await settle();
    expect(await claimName(locks, "tab-aaaaaa")).toBeUndefined();
  });

  it("lets the name go on release, and the next claim gets it", async () => {
    const locks = new FakeLocks();
    const claim = await claimName(locks, "tab-aaaaaa");
    claim!.release();
    await settle();
    expect(locks.held.size).toBe(0);
    expect((await claimName(locks, "tab-aaaaaa"))?.name).toBe("tab-aaaaaa");
  });

  it("can be released twice, and the second time does not take away somebody else's claim", async () => {
    const locks = new FakeLocks();
    const first = await claimName(locks, "tab-aaaaaa");
    first!.release();
    await settle();
    const second = await claimName(locks, "tab-aaaaaa");
    first!.release(); // a stale claim
    await settle();
    expect(locks.held.has(`${LOCK_PREFIX}tab-aaaaaa`)).toBe(true);
    second!.release();
  });

  it("does not let one name stand in the way of another", async () => {
    const locks = new FakeLocks();
    const a = await claimName(locks, "tab-aaaaaa");
    const b = await claimName(locks, "tab-bbbbbb");
    expect(a && b).toBeTruthy();
    a!.release();
    await settle();
    expect([...locks.held]).toEqual([`${LOCK_PREFIX}tab-bbbbbb`]);
  });

  it("rejects when the browser will not do locks, which is not the same as a name being taken", async () => {
    const locks = new FakeLocks();
    locks.refuses = new Error("SecurityError: locks need a secure page");
    await expect(claimName(locks, "tab-aaaaaa")).rejects.toThrow("SecurityError");
  });

  it("rejects when asking throws on the spot", async () => {
    const locks = {
      request: () => {
        throw new Error("no locks here");
      },
    };
    await expect(claimName(locks, "tab-aaaaaa")).rejects.toThrow("no locks here");
  });
});

describe("listing the tabs that are open", () => {
  it("names the tabs that hold a name", async () => {
    const locks = new FakeLocks();
    await claimName(locks, "tab-aaaaaa");
    await claimName(locks, "tab-bbbbbb");
    expect((await openTabNames(locks))?.sort()).toEqual(["tab-aaaaaa", "tab-bbbbbb"]);
  });

  it("is empty when no tab holds a name", async () => {
    expect(await openTabNames(new FakeLocks())).toEqual([]);
  });

  it("leaves out locks that are not tabs'", async () => {
    const locks = new FakeLocks();
    locks.held.add("some-other-site-lock");
    locks.held.add(`${LOCK_PREFIX}phone`);
    locks.held.add(`${LOCK_PREFIX}tab-ABCDEF`);
    locks.held.add(`${LOCK_PREFIX}tab-abc123`);
    expect(await openTabNames(locks)).toEqual(["tab-abc123"]);
  });

  it("leaves out a lock whose name only ends like a tab's", async () => {
    const locks = new FakeLocks();
    locks.held.add("x".repeat(LOCK_PREFIX.length) + "tab-abc123"); // as long as the prefix, and not it
    locks.held.add(`other-site:${LOCK_PREFIX}tab-abc123`);
    expect(await openTabNames(locks)).toEqual([]);
  });

  it("copes with a lock that has no name, and with nothing held", async () => {
    const odd = { request: async () => undefined, query: async () => ({ held: [{}, { name: undefined }] }) };
    expect(await openTabNames(odd)).toEqual([]);
    expect(await openTabNames({ request: async () => undefined, query: async () => ({}) })).toEqual([]);
  });

  it("says it cannot tell when the browser cannot list its locks", async () => {
    const locks = new FakeLocks();
    expect(await openTabNames(locks.withoutQuery())).toBeUndefined();
    locks.queryFails = new Error("query failed");
    expect(await openTabNames(locks)).toBeUndefined();
  });
});
