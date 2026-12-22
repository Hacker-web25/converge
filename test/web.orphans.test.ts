import { describe, expect, it } from "vitest";
import { listItems, type ChecklistState } from "../src/checklist";
import { digestOf } from "../src/digest";
import { claimName, LOCK_PREFIX } from "../src/web/claims";
import { Device } from "../src/web/device";
import { copyKeys } from "../src/web/keys";
import { MemoryHub } from "../src/web/link";
import { adoptCopies, claimOrphans } from "../src/web/orphans";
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

describe("reading the lists that were left behind", () => {
  const T0 = 1_700_000_000_000;

  /** A tab that was open, added these items, and was closed. */
  function leftBehind(storage: FakeStorage, name: string, ...items: string[]): void {
    const device = new Device({ id: name, storage, link: new MemoryHub().link(), namespace: NS, now: () => T0 });
    for (const item of items) device.add(item);
    device.close();
  }

  const texts = (state: ChecklistState) => listItems(state).map((item) => item.text);

  it("merges the lists of every tab it is given", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", "milk", "eggs");
    leftBehind(storage, "tab-bbbbbb", "bread");
    const got = adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]);
    expect(texts(got.state).sort()).toEqual(["bread", "eggs", "milk"]);
    expect(got.adopted).toEqual(["tab-aaaaaa", "tab-bbbbbb"]);
    expect(got.unreadable).toEqual([]);
  });

  it("is an empty list when there are no tabs to read", () => {
    const got = adoptCopies(new FakeStorage(), NS, []);
    expect(texts(got.state)).toEqual([]);
    expect(got.adopted).toEqual([]);
  });

  it("gives the same list whichever order the tabs come in", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", "milk");
    leftBehind(storage, "tab-bbbbbb", "bread");
    const one = adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]).state;
    const two = adoptCopies(storage, NS, ["tab-bbbbbb", "tab-aaaaaa"]).state;
    expect(digestOf(one)).toBe(digestOf(two));
  });

  it("reads a list from its good copy when the other is damaged", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", "milk");
    storage.setItem(copyKeys(NS, "tab-aaaaaa")[0]!, "not a saved list");
    const got = adoptCopies(storage, NS, ["tab-aaaaaa"]);
    expect(texts(got.state)).toEqual(["milk"]);
    expect(got.adopted).toEqual(["tab-aaaaaa"]);
  });

  it("does not count a list it could not read as adopted, and says which", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", "milk");
    leftBehind(storage, "tab-bbbbbb", "bread");
    for (const key of copyKeys(NS, "tab-bbbbbb")) storage.setItem(key, "damaged");
    const got = adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]);
    expect(texts(got.state)).toEqual(["milk"]);
    expect(got.adopted).toEqual(["tab-aaaaaa"]);
    expect(got.unreadable).toEqual(["tab-bbbbbb"]);
  });

  it("writes nothing and deletes nothing", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", "milk");
    for (const key of copyKeys(NS, "tab-bbbbbb")) storage.setItem(key, "damaged");
    const keys = new Map(storage.items);
    const writes = storage.writes;
    adoptCopies(storage, NS, ["tab-aaaaaa", "tab-bbbbbb"]);
    expect(storage.writes).toBe(writes);
    expect(new Map(storage.items)).toEqual(keys);
  });

  it("counts a name with nothing saved as adopted, with nothing to add", () => {
    const got = adoptCopies(new FakeStorage(), NS, ["tab-aaaaaa"]);
    expect(got.adopted).toEqual(["tab-aaaaaa"]);
    expect(texts(got.state)).toEqual([]);
  });

  it("keeps removed items removed, and what was ticked ticked", () => {
    const storage = new FakeStorage();
    const device = new Device({ id: "tab-aaaaaa", storage, link: new MemoryHub().link(), namespace: NS, now: () => T0 });
    const milk = device.add("milk");
    device.add("eggs");
    device.setDone(milk, true);
    const eggs = device.items().find((item) => item.text === "eggs")!.id;
    device.remove(eggs);
    device.close();
    const got = adoptCopies(storage, NS, ["tab-aaaaaa"]);
    expect(listItems(got.state).map((item) => [item.text, item.done])).toEqual([["milk", true]]);
  });

  it("lets a storage that fails be heard", () => {
    const storage = new FakeStorage();
    leftBehind(storage, "tab-aaaaaa", "milk");
    storage.broken = new Error("storage is off");
    expect(() => adoptCopies(storage, NS, ["tab-aaaaaa"])).toThrow("storage is off");
  });
});
