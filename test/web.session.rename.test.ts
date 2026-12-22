import { describe, expect, it, vi } from "vitest";
import { MemoryHub } from "../src/web/link";
import { NAME_KEY } from "../src/web/remembered";
import { TAB_NAMESPACE, TabSession, type TabDeps } from "../src/web/session";
import { isTabName } from "../src/web/tabname";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

const SAME = "tab-aaaaaa";

/** A browser without locks, where two tabs can end up with one name, and whose tabs have their own session storage. */
function browser() {
  const storage = new FakeStorage();
  const hub = new MemoryHub();
  const sessions: FakeStorage[] = [];
  let seed = 100;
  let clock = 1_700_000_000_000;
  const open = async (named?: string, extra: Partial<TabDeps> = {}) => {
    const session = new FakeStorage();
    if (named) session.setItem(NAME_KEY, named);
    sessions.push(session);
    clock += 1_000; // twins must not stamp the same millisecond: two items with one id cannot be told apart
    const start = clock;
    const tab = await TabSession.open({
      storage,
      session,
      channel: () => hub.link(),
      random: mulberry32(seed++),
      now: () => start,
      ...extra,
    });
    return { tab, session };
  };
  return { storage, hub, open };
}

const texts = (tab: TabSession) => tab.view().items.map((item) => item.text).sort();

describe("two tabs with one name", () => {
  it("both change their name, keep their lists, and then share them", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    expect(a.tab.name).toBe(SAME);
    expect(b.tab.name).toBe(SAME);
    a.tab.add("milk");
    b.tab.add("bread");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(isTabName(a.tab.name)).toBe(true);
    expect(isTabName(b.tab.name)).toBe(true);
    expect(a.tab.name).not.toBe(SAME);
    expect(b.tab.name).not.toBe(SAME);
    expect(a.tab.name).not.toBe(b.tab.name);
    expect(a.tab.view().renamedFrom).toBe(SAME);
    expect(b.tab.view().renamedFrom).toBe(SAME);
    // what each had when it renamed is still there...
    expect(texts(a.tab)).toContain("milk");
    expect(texts(b.tab)).toContain("bread");
    // ...and the two now share, since each has a name of its own
    hub.flush();
    hub.flush();
    expect(texts(a.tab)).toEqual(["bread", "milk"]);
    expect(texts(b.tab)).toEqual(["bread", "milk"]);
    expect(a.tab.view().digest).toBe(b.tab.view().digest);
  });

  it("remembers the new name for a reload, not the one that clashed", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(a.session.getItem(NAME_KEY)).toBe(a.tab.name);
    expect(b.session.getItem(NAME_KEY)).toBe(b.tab.name);
  });

  it("saves the list under the new name, so a reload finds it", async () => {
    const { open, hub, storage } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    b.tab.add("bread"); // a list with nothing in it has nothing to save
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    const keys = [...storage.items.keys()];
    expect(keys.some((key) => key.startsWith(`${TAB_NAMESPACE}:${a.tab.name}:`))).toBe(true);
    expect(keys.some((key) => key.startsWith(`${TAB_NAMESPACE}:${b.tab.name}:`))).toBe(true);
  });

  it("comes back under the new name, with the list, after a reload", async () => {
    const { open, hub, storage } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    b.tab.add("bread");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    const name = b.tab.name;
    b.tab.close();
    const again = await TabSession.open({
      storage,
      session: b.session,
      channel: () => hub.link(),
      random: mulberry32(1),
      now: () => 1_800_000_000_000,
    });
    expect(again.name).toBe(name);
    expect(texts(again)).toContain("bread");
  });

  it("tells the listeners that the name changed", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    const names: string[] = [];
    a.tab.subscribe(() => names.push(a.tab.view().name));
    a.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(names).toContain(a.tab.name);
    expect(names[0]).toBe(SAME);
  });

  it("is still editable, and shares what it did, after it has changed its name", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    const result = a.tab.add("eggs");
    expect(result.ok).toBe(true);
    hub.flush();
    hub.flush();
    expect(texts(b.tab)).toContain("eggs");
  });

  it("does not lose what was typed into the old device while the new name was being found", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    hub.flush(); // both are told; the renames have started but not finished
    a.tab.add("typed in the gap");
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(texts(a.tab)).toContain("typed in the gap");
  });

  it("changes its name only once, however many messages from the other tab follow", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    for (let i = 0; i < 5; i++) b.tab.add(`item ${i}`);
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(a.tab.view().renamedFrom).toBe(SAME);
    const name = a.tab.name;
    for (let i = 0; i < 3; i++) b.tab.add(`more ${i}`);
    hub.flush();
    await a.tab.renamed();
    expect(a.tab.name).toBe(name);
  });
});

describe("after a tab has changed its name", () => {
  it("closes the link of the device it left, and keeps the link of the new one", async () => {
    const { open, hub } = browser();
    const closed: boolean[] = [];
    const channel = () => {
      const link = hub.link();
      const at = closed.push(false) - 1;
      return {
        send: (text: string) => link.send(text),
        listen: (handler: (text: string) => void) => link.listen(handler),
        close: () => {
          closed[at] = true;
          link.close();
        },
      };
    };
    const a = await open(SAME, { channel });
    const b = await open(SAME);
    a.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(closed).toEqual([true, false]);
  });

  it("keeps telling the listeners about what it does and what other tabs do", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    const listener = vi.fn();
    a.tab.subscribe(listener);
    a.tab.add("eggs");
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    b.tab.add("rice");
    hub.flush();
    hub.flush();
    expect(listener).toHaveBeenCalled();
    expect(texts(a.tab)).toContain("rice");
  });

  it("lets go of the name it was choosing if the tab is closed before it had it", async () => {
    const { open, hub } = browser();
    const locks = new FakeLocks();
    const refused = new FakeLocks();
    refused.refuses = new Error("SecurityError");
    const a = await open(SAME, { locks });
    await open(SAME, { locks: refused }); // the same name, and nothing to say it is taken
    hub.flush(); // the first tab is told, and starts looking for a new name
    a.tab.close();
    await Promise.resolve();
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    expect([...locks.held]).toEqual([]);
    expect(a.tab.name).toBe(SAME);
  });
});

describe("where the name cannot be changed", () => {
  it("keeps the tab working on its old name and says why, if the new name cannot be saved for it", async () => {
    const { open, hub, storage } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    a.tab.add("milk");
    storage.quota = 0; // nothing more can be kept
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    // a tab that cannot keep its list under a new name carries it in memory and says it does not remember
    expect(a.tab.view().items.map((item) => item.text)).toContain("milk");
    expect(a.tab.remembers).toBe(false);
  });

  it("does nothing once the tab is closed", async () => {
    const { open, hub } = browser();
    const a = await open(SAME);
    const b = await open(SAME);
    const listener = vi.fn();
    a.tab.subscribe(listener);
    a.tab.close();
    b.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), b.tab.renamed()]);
    expect(a.tab.name).toBe(SAME);
    expect(listener).not.toHaveBeenCalled();
  });

  it("takes a free name with locks too, and lets go of the one that clashed", async () => {
    const { open, hub } = browser();
    const locks = new FakeLocks();
    // A tab whose browser refused it the lock has the same name as one that holds it.
    const a = await open(SAME, { locks });
    const b = await open(SAME, { locks }); // finds the name held and draws another, so no clash
    expect(b.tab.name).not.toBe(SAME);
    const refused = new FakeLocks();
    refused.refuses = new Error("SecurityError");
    const c = await open(SAME, { locks: refused });
    expect(c.tab.name).toBe(SAME); // one that no lock guards
    a.tab.add("milk");
    hub.flush();
    await Promise.all([a.tab.renamed(), c.tab.renamed()]);
    expect(a.tab.name).not.toBe(SAME);
    expect(c.tab.name).not.toBe(SAME);
    expect([...locks.held].some((name) => name.endsWith(SAME))).toBe(false);
  });
});
