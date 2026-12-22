import { describe, expect, it } from "vitest";
import { LOCK_PREFIX } from "../src/web/claims";
import { MemoryHub } from "../src/web/link";
import { NAME_KEY } from "../src/web/remembered";
import { TAB_NAMESPACE, TabSession, type TabDeps } from "../src/web/session";
import type { ListableStorage, StorageLike } from "../src/web/storage-store";
import { isTabName } from "../src/web/tabname";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The browser around some tabs: one local storage, one lock manager, one channel. Each tab has its own session storage. */
function browser() {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const hub = new MemoryHub();
  const random = mulberry32(11);
  const tabs: TabSession[] = [];
  const deps = (session: StorageLike = new FakeStorage(), extra: Partial<TabDeps> = {}): TabDeps => ({
    storage,
    session,
    locks,
    channel: () => hub.link(),
    random,
    now: () => 1_700_000_000_000,
    ...extra,
  });
  const open = async (session?: StorageLike, extra?: Partial<TabDeps>) => {
    const tab = await TabSession.open(deps(session, extra));
    tabs.push(tab);
    return tab;
  };
  return { storage, locks, hub, deps, open, tabs };
}

const texts = (tab: TabSession) => tab.device.items().map((item) => item.text);

describe("opening a tab", () => {
  it("gives the tab a name of its own and keeps its lists under it", async () => {
    const { open, storage } = browser();
    const tab = await open();
    expect(isTabName(tab.name)).toBe(true);
    tab.device.add("milk");
    const keys = [...storage.items.keys()];
    expect(keys.length).toBe(2);
    for (const key of keys) expect(key.startsWith(`${TAB_NAMESPACE}:${tab.name}:`)).toBe(true);
    expect(tab.remembers).toBe(true);
  });

  it("shares the list with another tab that is open", async () => {
    const { open, hub } = browser();
    const first = await open();
    const second = await open();
    expect(second.name).not.toBe(first.name);
    first.device.add("milk");
    hub.flush();
    expect(texts(second)).toEqual(["milk"]);
  });

  it("asks for the list as it opens, so a tab that opens late has it without anybody doing anything", async () => {
    const { open, hub } = browser();
    const first = await open();
    first.device.add("milk");
    hub.flush();
    const late = await open();
    hub.flush();
    expect(texts(late)).toEqual(["milk"]);
  });

  it("comes back with the same name and the same list after a reload", async () => {
    const { open, hub } = browser();
    const session = new FakeStorage();
    const before = await open(session);
    before.device.add("milk");
    before.close();
    await settle();
    const after = await open(session);
    hub.flush();
    expect(after.name).toBe(before.name);
    expect(texts(after)).toEqual(["milk"]);
  });

  it("gives a duplicated tab a name of its own, whose list starts empty", async () => {
    const { open, hub } = browser();
    const parentSession = new FakeStorage();
    const parent = await open(parentSession);
    parent.device.add("milk");
    const copy = new FakeStorage();
    copy.setItem(NAME_KEY, parent.name);
    const duplicate = await open(copy);
    expect(duplicate.name).not.toBe(parent.name);
    expect(duplicate.device.loaded.outcome).toBe("fresh");
    hub.flush();
    expect(texts(duplicate)).toEqual(["milk"]); // and it is told the list by its parent
  });

  it("lets go of the name it took if the tab cannot be opened", async () => {
    const { deps, locks } = browser();
    const channel = () => {
      throw new Error("no channel");
    };
    await expect(TabSession.open(deps(undefined, { channel }))).rejects.toThrow("no channel");
    await settle();
    expect([...locks.held]).toEqual([]);
  });

  it("works where there are no locks, and where locks are not allowed", async () => {
    const { open, locks } = browser();
    const without = await open(undefined, { locks: undefined });
    expect(isTabName(without.name)).toBe(true);
    locks.refuses = new Error("SecurityError");
    const refused = await open();
    expect(isTabName(refused.name)).toBe(true);
  });
});

describe("a tab whose browser will not keep anything", () => {
  it("still works, keeps its list in memory, and says it does not remember", async () => {
    const { open, storage, hub } = browser();
    storage.quota = 0;
    const tab = await open();
    expect(tab.remembers).toBe(false);
    tab.device.add("milk");
    expect(texts(tab)).toEqual(["milk"]);
    expect(storage.items.size).toBe(0);
    const other = await open();
    hub.flush();
    expect(texts(other)).toEqual(["milk"]); // it still shares with the tabs that are open
  });

  it("falls back to memory when what was saved cannot be read, though writing works", async () => {
    const { open, storage, hub, deps } = browser();
    const links: { closed: boolean }[] = [];
    const readsFail: ListableStorage = {
      get length() {
        return storage.length;
      },
      key: (index) => storage.key(index),
      getItem: () => {
        throw new Error("SecurityError: reading is not allowed");
      },
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: (key) => storage.removeItem(key),
    };
    const channel = () => {
      const link = hub.link();
      const mark = { closed: false };
      links.push(mark);
      return { send: (t: string) => link.send(t), listen: (h: (t: string) => void) => link.listen(h), close: () => ((mark.closed = true), link.close()) };
    };
    const tab = await TabSession.open({ ...deps(), storage: readsFail, channel });
    expect(tab.remembers).toBe(false);
    expect(links).toHaveLength(2);
    expect(links[0]!.closed).toBe(true); // the link of the device that could not be opened is not left on the channel
    expect(links[1]!.closed).toBe(false);
    tab.close();
  });
});

describe("closing a tab", () => {
  it("stops sharing, lets go of the name, and leaves the list in storage", async () => {
    const { open, locks, storage, hub } = browser();
    const first = await open();
    const second = await open();
    first.device.add("milk");
    hub.flush();
    first.close();
    await settle();
    expect(locks.held.has(LOCK_PREFIX + first.name)).toBe(false);
    expect(locks.held.has(LOCK_PREFIX + second.name)).toBe(true);
    first.device.add("bread"); // after closing, nothing is shared
    hub.flush();
    expect(texts(second)).toEqual(["milk"]);
    expect([...storage.items.keys()].some((key) => key.includes(first.name))).toBe(true);
  });

  it("can be done twice", async () => {
    const { open } = browser();
    const tab = await open();
    tab.close();
    expect(() => tab.close()).not.toThrow();
  });
});
