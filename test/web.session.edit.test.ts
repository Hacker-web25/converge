import { describe, expect, it } from "vitest";
import { MAX_TEXT_LENGTH } from "../src/web/itemtext";
import { MemoryHub } from "../src/web/link";
import { TabSession, type EditResult } from "../src/web/session";
import { FakeLocks } from "./helpers/fake-locks";
import { FakeStorage } from "./helpers/fake-storage";
import { mulberry32 } from "./helpers/prng";

async function openTab() {
  const storage = new FakeStorage();
  const hub = new MemoryHub();
  const random = mulberry32(5);
  const tab = await TabSession.open({
    storage,
    session: new FakeStorage(),
    locks: new FakeLocks(),
    channel: () => hub.link(),
    random,
    now: () => 1_700_000_000_000,
  });
  return { tab, storage, hub };
}

const idOf = (result: EditResult): string => {
  if (!result.ok) throw new Error(`expected an id, got: ${result.message}`);
  return result.id;
};
const refusalOf = (result: EditResult) => (result.ok ? "ok" : result.refusal);
const texts = (tab: TabSession) => tab.device.items().map((item) => item.text);

describe("adding", () => {
  it("adds an item with the text trimmed, and says its id", async () => {
    const { tab } = await openTab();
    const id = idOf(tab.add("  milk  "));
    expect(tab.device.items()).toEqual([{ id, text: "milk", done: false }]);
  });

  it("refuses empty text and text that is too long, and changes nothing", async () => {
    const { tab, storage } = await openTab();
    const empty = tab.add("   ");
    expect(refusalOf(empty)).toBe("empty");
    const long = tab.add("x".repeat(MAX_TEXT_LENGTH + 1));
    expect(refusalOf(long)).toBe("too-long");
    expect(long.ok ? "" : long.message).toContain(String(MAX_TEXT_LENGTH + 1));
    expect(texts(tab)).toEqual([]);
    expect(storage.items.size).toBe(0);
  });

  it("does not make the change when the browser will not keep it, and says so", async () => {
    const { tab, storage } = await openTab();
    tab.add("milk");
    storage.quota = 0;
    const result = tab.add("bread");
    expect(refusalOf(result)).toBe("not-saved");
    expect(result.ok ? "" : result.message).toContain("could not save");
    expect(texts(tab)).toEqual(["milk"]);
    storage.quota = Infinity;
    expect(refusalOf(tab.add("bread"))).toBe("ok");
    expect(texts(tab)).toEqual(["milk", "bread"]);
  });
});

describe("changing an item", () => {
  it("changes the text, trimmed", async () => {
    const { tab } = await openTab();
    const id = idOf(tab.add("milk"));
    expect(refusalOf(tab.setText(id, " oat milk "))).toBe("ok");
    expect(texts(tab)).toEqual(["oat milk"]);
  });

  it("refuses text that is empty, too long, or what the item already says", async () => {
    const { tab } = await openTab();
    const id = idOf(tab.add("milk"));
    expect(refusalOf(tab.setText(id, ""))).toBe("empty");
    expect(refusalOf(tab.setText(id, "y".repeat(MAX_TEXT_LENGTH + 1)))).toBe("too-long");
    expect(refusalOf(tab.setText(id, "  milk "))).toBe("unchanged");
    expect(texts(tab)).toEqual(["milk"]);
  });

  it("ticks, unticks and toggles", async () => {
    const { tab } = await openTab();
    const id = idOf(tab.add("milk"));
    expect(refusalOf(tab.setDone(id, true))).toBe("ok");
    expect(tab.device.items()[0]!.done).toBe(true);
    expect(refusalOf(tab.setDone(id, true))).toBe("unchanged");
    expect(refusalOf(tab.toggle(id))).toBe("ok");
    expect(tab.device.items()[0]!.done).toBe(false);
    expect(refusalOf(tab.setDone(id, false))).toBe("unchanged");
  });

  it("does not make a change that cannot be saved", async () => {
    const { tab, storage } = await openTab();
    const id = idOf(tab.add("milk"));
    storage.quota = 0;
    expect(refusalOf(tab.setText(id, "bread"))).toBe("not-saved");
    expect(refusalOf(tab.toggle(id))).toBe("not-saved");
    expect(refusalOf(tab.remove(id))).toBe("not-saved");
    expect(tab.device.items()).toEqual([{ id, text: "milk", done: false }]);
  });
});

describe("removing and restoring", () => {
  it("removes an item, and brings it back with its text and tick", async () => {
    const { tab } = await openTab();
    const id = idOf(tab.add("milk"));
    tab.setDone(id, true);
    expect(refusalOf(tab.remove(id))).toBe("ok");
    expect(texts(tab)).toEqual([]);
    expect(refusalOf(tab.restore(id))).toBe("ok");
    expect(tab.device.items()).toEqual([{ id, text: "milk", done: true }]);
  });

  it("refuses to remove, change or tick an item that is not there, and to restore one that is, or one never heard of", async () => {
    const { tab } = await openTab();
    const id = idOf(tab.add("milk"));
    expect(refusalOf(tab.restore(id))).toBe("unchanged");
    tab.remove(id);
    expect(refusalOf(tab.remove(id))).toBe("missing");
    expect(refusalOf(tab.setText(id, "bread"))).toBe("missing");
    expect(refusalOf(tab.setDone(id, true))).toBe("missing");
    expect(refusalOf(tab.toggle(id))).toBe("missing");
    expect(refusalOf(tab.restore("nobody"))).toBe("missing");
  });

  it("says an item was taken away by another tab when it was, instead of throwing", async () => {
    const { tab, hub } = await openTab();
    const other = await TabSession.open({
      storage: new FakeStorage(),
      session: new FakeStorage(),
      channel: () => hub.link(),
      random: mulberry32(99),
      now: () => 1_700_000_000_500,
    });
    const id = idOf(tab.add("milk"));
    hub.flush();
    expect(texts(other)).toEqual(["milk"]);
    other.remove(id);
    hub.flush();
    expect(refusalOf(tab.setText(id, "bread"))).toBe("missing");
    expect(refusalOf(tab.restore(id))).toBe("ok");
    hub.flush();
    expect(texts(other)).toEqual(["milk"]);
  });
});
