import { describe, expect, it } from "vitest";
import { claimName, LOCK_PREFIX } from "../src/web/claims";
import { copyKeys } from "../src/web/keys";
import { claimOrphans } from "../src/web/orphans";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";

const NS = "converge-tabs";
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Storage in which each of these devices has saved something. */
function saved(...devices: string[]): FakeStorage {
  const storage = new FakeStorage();
  for (const device of devices) for (const key of copyKeys(NS, device)) storage.setItem(key, "x");
  return storage;
}

describe("finding the lists that closed tabs left behind", () => {
  it("claims the names that are stored and held by nobody", async () => {
    const locks = new FakeLocks();
    const claims = await claimOrphans(saved("tab-aaaaaa", "tab-bbbbbb"), NS, locks, "tab-cccccc");
    expect(claims.map((claim) => claim.name).sort()).toEqual(["tab-aaaaaa", "tab-bbbbbb"]);
    expect([...locks.held].sort()).toEqual([`${LOCK_PREFIX}tab-aaaaaa`, `${LOCK_PREFIX}tab-bbbbbb`]);
  });

  it("leaves alone a name that an open tab holds", async () => {
    const locks = new FakeLocks();
    await claimName(locks, "tab-aaaaaa"); // an open tab
    const claims = await claimOrphans(saved("tab-aaaaaa", "tab-bbbbbb"), NS, locks, "tab-cccccc");
    expect(claims.map((claim) => claim.name)).toEqual(["tab-bbbbbb"]);
  });

  it("leaves alone the calling tab's own name, and does not even ask for it", async () => {
    const locks = new FakeLocks();
    const claims = await claimOrphans(saved("tab-cccccc", "tab-bbbbbb"), NS, locks, "tab-cccccc");
    expect(claims.map((claim) => claim.name)).toEqual(["tab-bbbbbb"]);
    expect(locks.asked).not.toContain(`${LOCK_PREFIX}tab-cccccc`);
  });

  it("leaves alone devices that are not tabs", async () => {
    const locks = new FakeLocks();
    const claims = await claimOrphans(saved("phone", "laptop", "tab-ABCDEF", "tab-bbbbbb"), NS, locks, "tab-cccccc");
    expect(claims.map((claim) => claim.name)).toEqual(["tab-bbbbbb"]);
    expect(locks.asked).toEqual([`${LOCK_PREFIX}tab-bbbbbb`]);
  });

  it("finds nothing in another namespace", async () => {
    const storage = new FakeStorage();
    for (const key of copyKeys("converge", "tab-aaaaaa")) storage.setItem(key, "x");
    expect(await claimOrphans(storage, NS, new FakeLocks(), "tab-cccccc")).toEqual([]);
  });

  it("finds nothing when nothing is stored", async () => {
    expect(await claimOrphans(new FakeStorage(), NS, new FakeLocks(), "tab-cccccc")).toEqual([]);
  });

  it("holds what it claimed until the claims are released, so a second tab cannot claim the same", async () => {
    const locks = new FakeLocks();
    const storage = saved("tab-aaaaaa");
    const first = await claimOrphans(storage, NS, locks, "tab-cccccc");
    expect(await claimOrphans(storage, NS, locks, "tab-dddddd")).toEqual([]);
    first[0]!.release();
    await settle();
    expect((await claimOrphans(storage, NS, locks, "tab-dddddd")).map((claim) => claim.name)).toEqual(["tab-aaaaaa"]);
  });

  it("lets go of what it had claimed, and passes the error on, when the browser will not do locks", async () => {
    const locks = new FakeLocks();
    const real = locks.request.bind(locks);
    locks.request = async (name, options, callback) => {
      if (name.endsWith("tab-bbbbbb")) throw new Error("SecurityError");
      return real(name, options, callback);
    };
    await expect(claimOrphans(saved("tab-aaaaaa", "tab-bbbbbb"), NS, locks, "tab-cccccc")).rejects.toThrow("SecurityError");
    await settle();
    expect(locks.held.size).toBe(0);
  });

  it("passes on a storage that cannot be read", async () => {
    const storage = saved("tab-aaaaaa");
    storage.broken = new Error("storage is off");
    await expect(claimOrphans(storage, NS, new FakeLocks(), "tab-cccccc")).rejects.toThrow("storage is off");
  });
});
