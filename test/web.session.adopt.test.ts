import { describe, expect, it } from "vitest";
import { MemoryHub } from "../src/web/link";
import { copyKeys } from "../src/web/keys";
import { TAB_NAMESPACE, TabSession, type TabDeps } from "../src/web/session";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function browser() {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const hub = new MemoryHub();
  const random = mulberry32(21);
  const deps = (extra: Partial<TabDeps> = {}): TabDeps => ({
    storage,
    session: new FakeStorage(),
    locks,
    channel: () => hub.link(),
    random,
    now: () => 1_700_000_000_000,
    ...extra,
  });
  const open = (extra?: Partial<TabDeps>) => TabSession.open(deps(extra));
  /** The names whose lists are in storage. */
  const stored = () => new Set([...storage.items.keys()].map((key) => key.split(":")[1]!));
  return { storage, locks, hub, open, stored, deps };
}

const texts = (tab: TabSession) => tab.device.items().map((item) => item.text);

/** A tab that is open, adds these items, and is closed. Returns its name. */
async function closedTabWith(open: () => Promise<TabSession>, ...items: string[]): Promise<string> {
  const tab = await open();
  for (const item of items) tab.device.add(item);
  tab.close();
  await settle();
  return tab.name;
}

/** Several tabs open together, each adding its own items, and then all closed. Returns their names. */
async function closedTogether(open: () => Promise<TabSession>, ...lists: string[][]): Promise<string[]> {
  const tabs: TabSession[] = [];
  for (const list of lists) {
    const tab = await open();
    for (const item of list) tab.device.add(item);
    tabs.push(tab);
  }
  for (const tab of tabs) tab.close();
  await settle();
  return tabs.map((tab) => tab.name);
}

describe("a tab that opens after others have closed", () => {
  it("takes over the list a closed tab left, and deletes the copies it came from", async () => {
    const { open, stored } = browser();
    const gone = await closedTabWith(open, "milk", "eggs");
    const tab = await open();
    expect(texts(tab)).toEqual(["milk", "eggs"]);
    expect(tab.adopted).toEqual([gone]);
    expect(stored()).toEqual(new Set([tab.name]));
  });

  it("has saved what it took over under its own name before it forgot the old copies", async () => {
    const { open, deps } = browser();
    await closedTabWith(open, "milk");
    const tab = await open();
    const session = new FakeStorage();
    session.setItem("converge-tab:name", tab.name);
    tab.close();
    await settle();
    const reloaded = await TabSession.open({ ...deps(), session });
    expect(reloaded.name).toBe(tab.name);
    expect(texts(reloaded)).toEqual(["milk"]);
    expect(reloaded.adopted).toEqual([]);
  });

  it("merges the lists of several closed tabs", async () => {
    const { open } = browser();
    const [a, b] = await closedTogether(open, ["milk"], ["bread"]);
    const tab = await open();
    expect(texts(tab).sort()).toEqual(["bread", "milk"]);
    expect([...tab.adopted].sort()).toEqual([a, b].sort());
  });

  it("does not take over the list of a tab that is still open", async () => {
    const { open, hub, stored } = browser();
    const first = await open();
    first.device.add("milk");
    const second = await open();
    expect(second.adopted).toEqual([]);
    expect(texts(second)).toEqual([]); // before the messages arrive
    expect(stored()).toEqual(new Set([first.name]));
    hub.flush();
    expect(texts(second)).toEqual(["milk"]); // by sync, as ever
    expect(stored()).toEqual(new Set([first.name, second.name]));
  });

  it("does not show an item twice when both the closed tab's copy and an open tab have it", async () => {
    const { open, hub } = browser();
    const a = await open();
    const b = await open();
    a.device.add("milk");
    hub.flush();
    b.close();
    await settle();
    const c = await open();
    hub.flush();
    expect(texts(c)).toEqual(["milk"]);
    expect(c.adopted).toEqual([b.name]);
  });

  it("leaves a list it cannot read where it is, says so, and still takes the others", async () => {
    const { open, storage, stored } = browser();
    const [good, bad] = await closedTogether(open, ["milk"], ["bread"]);
    for (const key of copyKeys(TAB_NAMESPACE, bad!)) storage.setItem(key, "damaged");
    const tab = await open();
    expect(texts(tab)).toEqual(["milk"]);
    expect(tab.adopted).toEqual([good]);
    expect(tab.unreadable).toEqual([bad]);
    expect(stored().has(bad!)).toBe(true);
    expect(stored().has(good!)).toBe(false);
  });

  it("takes a list over one tab at a time: a tab that opens after another has taken it finds nothing more to take", async () => {
    const { open } = browser();
    const gone = await closedTabWith(open, "milk");
    const first = await open();
    first.close();
    await settle();
    const second = await open();
    expect(first.adopted).toEqual([gone]);
    expect(second.adopted).toEqual([first.name]);
    expect(texts(second)).toEqual(["milk"]);
  });

  it("takes over a list from its good copy when the other copy is damaged", async () => {
    const { open, storage } = browser();
    const gone = await closedTabWith(open, "milk");
    storage.setItem(copyKeys(TAB_NAMESPACE, gone)[0]!, "damaged");
    const tab = await open();
    expect(texts(tab)).toEqual(["milk"]);
    expect(tab.adopted).toEqual([gone]);
  });

  it("holds a closed tab's list for itself while it takes it, so two tabs that open at once do not both take it", async () => {
    const { open, hub, stored } = browser();
    const gone = await closedTabWith(open, "milk");
    const [a, b] = await Promise.all([open(), open()]);
    expect(a.adopted.length + b.adopted.length).toBe(1);
    hub.flush();
    expect(texts(a)).toEqual(["milk"]);
    expect(texts(b)).toEqual(["milk"]);
    expect(stored().has(gone)).toBe(false);
  });

  it("lets go of the closed tabs' names once it has their lists", async () => {
    const { open, locks } = browser();
    const gone = await closedTabWith(open, "milk");
    const tab = await open();
    await settle();
    expect([...locks.held].map((name) => name.split(":")[1])).toEqual([tab.name]);
    expect(tab.adopted).toEqual([gone]);
  });
});

describe("where the lists cannot be taken over", () => {
  it("takes nothing where there are no locks, because a closed tab cannot be told from an open one", async () => {
    const { open, stored } = browser();
    const gone = await closedTabWith(open, "milk");
    const tab = await open({ locks: undefined });
    expect(texts(tab)).toEqual([]);
    expect(tab.adopted).toEqual([]);
    expect(stored().has(gone)).toBe(true);
  });

  it("takes nothing, and does not fail, where locks are not allowed", async () => {
    const { open, locks, stored } = browser();
    const gone = await closedTabWith(open, "milk");
    locks.refuses = new Error("SecurityError");
    const tab = await open();
    expect(tab.adopted).toEqual([]);
    expect(stored().has(gone)).toBe(true);
  });

  it("shows what it took over but keeps the old copies when it cannot save it, so nothing is lost", async () => {
    const { open, storage, stored } = browser();
    const gone = await closedTabWith(open, "milk", "bread", "eggs", "rice", "tea");
    let total = 0;
    for (const value of storage.items.values()) total += value.length;
    storage.quota = total + 1; // room for the probe, and for the old copies, and not for two more
    const tab = await open();
    expect(tab.remembers).toBe(false);
    expect(texts(tab)).toEqual(["milk", "bread", "eggs", "rice", "tea"]);
    expect(stored()).toEqual(new Set([gone]));
  });
});
