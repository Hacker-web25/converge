import { describe, expect, it, vi } from "vitest";
import { LOCK_PREFIX } from "../src/web/claims";
import { MemoryHub } from "../src/web/link";
import { TabSession, type EditResult } from "../src/web/session";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

function browser() {
  const storage = new FakeStorage();
  const locks = new FakeLocks();
  const hub = new MemoryHub();
  const random = mulberry32(8);
  const open = (extra: { locks?: FakeLocks | undefined } = {}) =>
    TabSession.open({
      storage,
      session: new FakeStorage(),
      locks: "locks" in extra ? extra.locks : locks,
      channel: () => hub.link(),
      random,
      now: () => 1_700_000_000_000,
    });
  return { storage, locks, hub, open };
}

const idOf = (result: EditResult): string => {
  if (!result.ok) throw new Error(result.message);
  return result.id;
};

describe("view", () => {
  it("shows the name, the items, the removed items and the fingerprint", async () => {
    const { open } = browser();
    const tab = await open();
    const milk = idOf(tab.add("milk"));
    const bread = idOf(tab.add("bread"));
    tab.setDone(milk, true);
    tab.remove(bread);
    const view = tab.view();
    expect(view.name).toBe(tab.name);
    expect(view.items).toEqual([{ id: milk, text: "milk", done: true }]);
    expect(view.removed).toEqual([{ id: bread, text: "bread", done: false }]);
    expect(view.digest).toBe(tab.device.digest().slice(0, 8));
    expect(view.digest).toMatch(/^[0-9a-f]{8}$/);
    expect(view.remembers).toBe(true);
    expect(view.adopted).toEqual([]);
    expect(view.error).toBeUndefined();
  });

  it("is a copy: drawing it cannot change the tab", async () => {
    const { open } = browser();
    const tab = await open();
    tab.add("milk");
    const view = tab.view();
    (view.items as { text: string }[])[0]!.text = "changed";
    expect(tab.view().items[0]!.text).toBe("milk");
  });

  it("has the same digits on two tabs that hold the same list, and different ones when they do not", async () => {
    const { open, hub } = browser();
    const a = await open();
    const b = await open();
    a.add("milk");
    expect(a.view().digest).not.toBe(b.view().digest);
    hub.flush();
    expect(a.view().digest).toBe(b.view().digest);
  });

  it("says what a tab took over, and what it could not read", async () => {
    const { open, storage } = browser();
    const first = await open();
    first.add("milk");
    first.close();
    const second = await open();
    expect(second.view().adopted).toEqual([first.name]);
    expect(storage.items.size).toBeGreaterThan(0);
  });
});

describe("error", () => {
  it("shows a text that was too long until a change works", async () => {
    const { open } = browser();
    const tab = await open();
    tab.add("x".repeat(300));
    expect(tab.view().error).toContain("300");
    tab.add("");
    expect(tab.view().error).toContain("300"); // an empty text is not worth a message, and does not clear one
    tab.add("milk");
    expect(tab.view().error).toBeUndefined();
  });

  it("shows a change the browser would not keep, and clears when the next one is kept", async () => {
    const { open, storage } = browser();
    const tab = await open();
    storage.quota = 0;
    tab.add("milk");
    expect(tab.view().error).toContain("could not save");
    storage.quota = Infinity;
    tab.add("milk");
    expect(tab.view().error).toBeUndefined();
    expect(tab.view().items.map((item) => item.text)).toEqual(["milk"]);
  });

  it("does not show a refusal that is not the person's mistake", async () => {
    const { open } = browser();
    const tab = await open();
    const id = idOf(tab.add("milk"));
    tab.remove(id);
    tab.remove(id);
    tab.setText(id, "bread");
    expect(tab.view().error).toBeUndefined();
  });

  it("shows why a change from another tab could not be kept", async () => {
    const { open, storage, hub } = browser();
    const a = await open();
    const b = await open();
    a.add("milk");
    storage.quota = 0;
    hub.flush();
    expect(b.view().items).toEqual([]);
    expect(b.view().error).toContain("could not save");
  });
});

describe("subscribe", () => {
  it("tells the listener after an edit, a change that comes from another tab, and an error", async () => {
    const { open, hub } = browser();
    const a = await open();
    const b = await open();
    const listener = vi.fn();
    a.subscribe(listener);
    a.add("milk");
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    b.add("bread");
    hub.flush();
    expect(listener).toHaveBeenCalled();
    listener.mockClear();
    a.add("x".repeat(300));
    expect(listener).toHaveBeenCalledTimes(1);
    a.add("y".repeat(300)); // the same words again: nothing new to draw
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("stops when asked, and when the tab is closed", async () => {
    const { open } = browser();
    const tab = await open();
    const stopped = vi.fn();
    const closed = vi.fn();
    const stop = tab.subscribe(stopped);
    tab.subscribe(closed);
    stop();
    tab.add("milk");
    expect(stopped).not.toHaveBeenCalled();
    expect(closed).toHaveBeenCalledTimes(1);
    tab.close();
    tab.add("bread");
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe("how many tabs are open", () => {
  it("is not known until asked", async () => {
    const { open } = browser();
    const tab = await open();
    expect(tab.view().tabs).toBeUndefined();
  });

  it("counts the tabs that are open, this one included, and tells the listener when it changes", async () => {
    const { open } = browser();
    const a = await open();
    const listener = vi.fn();
    a.subscribe(listener);
    await a.refreshTabs();
    expect(a.view().tabs).toBe(1);
    expect(listener).toHaveBeenCalledTimes(1);
    await a.refreshTabs();
    expect(listener).toHaveBeenCalledTimes(1); // the same number is not news
    const b = await open();
    const c = await open();
    await a.refreshTabs();
    expect(a.view().tabs).toBe(3);
    b.close();
    c.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await a.refreshTabs();
    expect(a.view().tabs).toBe(1);
  });

  it("stays unknown where there are no locks, where they cannot be listed, or where listing fails", async () => {
    const { open, locks } = browser();
    const without = await open({ locks: undefined });
    await without.refreshTabs();
    expect(without.view().tabs).toBeUndefined();
    const failing = await open();
    locks.queryFails = new Error("boom");
    await failing.refreshTabs();
    expect(failing.view().tabs).toBeUndefined();
  });

  it("stays unknown for a tab that could not hold its name, as the list would leave it out", async () => {
    const { open, locks } = browser();
    locks.refuses = new Error("SecurityError"); // taking a lock is refused, though listing them is not
    const tab = await open();
    await tab.refreshTabs();
    expect(tab.view().tabs).toBeUndefined();
  });

  it("goes back to unknown if the browser stops being able to say", async () => {
    const { open, locks } = browser();
    const tab = await open();
    await tab.refreshTabs();
    expect(tab.view().tabs).toBe(1);
    locks.queryFails = new Error("boom");
    await tab.refreshTabs();
    expect(tab.view().tabs).toBeUndefined();
  });

  it("counts itself even if the browser's list was taken before its own lock showed", async () => {
    const { open, locks } = browser();
    const tab = await open();
    locks.held.delete(LOCK_PREFIX + tab.name);
    await tab.refreshTabs();
    expect(tab.view().tabs).toBe(1);
  });

  it("does nothing after the tab is closed", async () => {
    const { open } = browser();
    const tab = await open();
    const listener = vi.fn();
    tab.subscribe(listener);
    tab.close();
    await tab.refreshTabs();
    expect(tab.view().tabs).toBeUndefined();
    expect(listener).not.toHaveBeenCalled();
  });
});
