import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems, removeItem, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { frontierOf } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { MemoryStore, type Store } from "../src/store";

/** The document `saveChecklist` writes for a device that holds no more than its checklist. */
function savedText(state: ChecklistState): string {
  return encodeSaved(state, frontierOf(state));
}

function listWith(node: string, wall: number, ...texts: string[]): ChecklistState {
  const clock = new HybridClock(node, () => wall);
  let state = emptyChecklist();
  for (const text of texts) state = addItem(state, clock, text).state;
  return state;
}

/** A store whose reads or writes fail, as a disk can. */
class BrokenStore implements Store {
  writes = 0;
  constructor(
    private readonly failRead = false,
    private readonly failWrite = false,
  ) {}
  read(): string | undefined {
    if (this.failRead) throw new Error("disk read error");
    return undefined;
  }
  write(): void {
    this.writes++;
    if (this.failWrite) throw new Error("disk full");
  }
}

describe("saveChecklist", () => {
  it("writes the same document to every copy", () => {
    const copies = [new MemoryStore(), new MemoryStore(), new MemoryStore()];
    const state = listWith("phone", 1_000, "milk", "eggs");
    saveChecklist(copies, state);
    for (const copy of copies) expect(copy.read()).toBe(savedText(state));
  });

  it("replaces what was stored", () => {
    const copy = new MemoryStore();
    saveChecklist([copy], listWith("phone", 1_000, "milk"));
    const later = listWith("phone", 2_000, "milk", "eggs");
    saveChecklist([copy], later);
    expect(copy.read()).toBe(savedText(later));
  });

  it("writes the copies one at a time, in the order given", () => {
    const order: string[] = [];
    const named = (name: string): Store => ({
      read: () => undefined,
      write: () => void order.push(name),
    });
    saveChecklist([named("first"), named("second"), named("third")], emptyChecklist());
    expect(order).toEqual(["first", "second", "third"]);
  });

  it("stops at the first copy that fails, leaving the later ones untouched", () => {
    const failing = new BrokenStore(false, true);
    const later = new BrokenStore();
    const untouched = new MemoryStore("previous");
    expect(() => saveChecklist([new MemoryStore(), failing, later, untouched], emptyChecklist())).toThrow(
      "disk full",
    );
    expect(failing.writes).toBe(1);
    expect(later.writes).toBe(0);
    expect(untouched.read()).toBe("previous");
  });

  it("needs at least one copy", () => {
    expect(() => saveChecklist([], emptyChecklist())).toThrow(RangeError);
  });

  it("lets a store's read error through, and writes nothing", () => {
    const broken = new BrokenStore(true, false);
    const other = new BrokenStore();
    expect(() => saveChecklist([other, broken], emptyChecklist())).toThrow("disk read error");
    expect(other.writes).toBe(0);
    expect(broken.writes).toBe(0);
  });

  describe("the order of the writes", () => {
    const older = listWith("phone", 1_000, "milk");
    const newer = listWith("phone", 1_000, "milk", "eggs");
    const upToDate = (state = older) => new MemoryStore(savedText(state));
    /** A store that remembers when it was written. */
    function logged(inner: Store, name: string, order: string[]): Store {
      return { read: () => inner.read(), write: (text) => (order.push(name), inner.write(text)) };
    }

    it("writes copies that are damaged or missing before copies that are up to date", () => {
      const order: string[] = [];
      saveChecklist(
        [
          logged(upToDate(), "good first", order),
          logged(new MemoryStore("{ not a checklist"), "damaged second", order),
          logged(new MemoryStore(), "missing third", order),
          logged(upToDate(), "good fourth", order),
        ],
        newer,
      );
      expect(order).toEqual(["damaged second", "missing third", "good first", "good fourth"]);
    });

    it("writes a copy that is readable but behind before the copy that is up to date", () => {
      const order: string[] = [];
      saveChecklist(
        [logged(upToDate(newer), "current", order), logged(upToDate(older), "behind", order)],
        listWith("phone", 1_000, "milk", "eggs", "tea"),
      );
      expect(order).toEqual(["behind", "current"]);
    });

    it("keeps the order it was given among copies in the same state", () => {
      const order: string[] = [];
      saveChecklist(
        [logged(upToDate(), "one", order), logged(upToDate(), "two", order), logged(upToDate(), "three", order)],
        newer,
      );
      expect(order).toEqual(["one", "two", "three"]);
    });

    it("counts a copy with a flipped character as damaged", () => {
      const order: string[] = [];
      const flipped = savedText(older).replace("milk", "mink");
      saveChecklist([logged(upToDate(), "good", order), logged(new MemoryStore(flipped), "flipped", order)], newer);
      expect(order).toEqual(["flipped", "good"]);
    });

    it("leaves the up-to-date copy alone if replacing the other one fails", () => {
      const current = upToDate(newer);
      const before = current.read();
      const failing: Store = {
        read: () => savedText(older),
        write: () => {
          throw new Error("disk full");
        },
      };
      expect(() => saveChecklist([current, failing], listWith("phone", 1_000, "milk", "eggs", "tea"))).toThrow(
        "disk full",
      );
      expect(current.read()).toBe(before);
    });
  });
});

describe("loadChecklist", () => {
  it("reports a fresh start when nothing was ever saved", () => {
    const result = loadChecklist([new MemoryStore(), new MemoryStore()]);
    expect(result.outcome).toBe("fresh");
    expect(canonicalForm(result.state)).toBe(canonicalForm(emptyChecklist()));
    expect(result.copies).toEqual([{ status: "missing" }, { status: "missing" }]);
  });

  it("gives back what was saved", () => {
    const copies = [new MemoryStore(), new MemoryStore()];
    const state = listWith("phone", 1_000, "milk", "eggs");
    saveChecklist(copies, state);
    const result = loadChecklist(copies);
    expect(result.outcome).toBe("ok");
    expect(result.state).toEqual(state);
    expect(result.copies).toEqual([{ status: "ok" }, { status: "ok" }]);
  });

  it("works with a single copy", () => {
    const copy = new MemoryStore();
    const state = listWith("phone", 1_000, "milk");
    saveChecklist([copy], state);
    expect(loadChecklist([copy]).state).toEqual(state);
  });

  it("recovers from a damaged copy using the good one, and says what was wrong", () => {
    const good = new MemoryStore();
    const bad = new MemoryStore();
    const state = listWith("phone", 1_000, "milk", "eggs");
    saveChecklist([good], state);
    bad.write(savedText(state).slice(0, 100));
    const result = loadChecklist([bad, good]);
    expect(result.outcome).toBe("recovered");
    expect(result.state).toEqual(state);
    expect(result.copies[0]).toMatchObject({ status: "damaged" });
    expect(result.copies[1]).toEqual({ status: "ok" });
  });

  it("is fine with a missing copy next to a good one", () => {
    const good = new MemoryStore();
    saveChecklist([good], listWith("phone", 1_000, "milk"));
    const result = loadChecklist([good, new MemoryStore()]);
    expect(result.outcome).toBe("ok");
    expect(listItems(result.state).map((item) => item.text)).toEqual(["milk"]);
  });

  it("merges copies that hold different versions, so the newer one wins", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const first = addItem(emptyChecklist(), clock, "milk");
    const later = removeItem(addItem(first.state, clock, "eggs").state, first.id);
    const older = new MemoryStore(savedText(first.state));
    const newer = new MemoryStore(savedText(later));
    for (const copies of [[older, newer], [newer, older]]) {
      const result = loadChecklist(copies);
      expect(result.outcome).toBe("ok");
      expect(canonicalForm(result.state)).toBe(canonicalForm(later));
    }
  });

  it("merges copies that differ in other ways, as it would two devices", () => {
    const a = new MemoryStore(savedText(listWith("phone", 1_000, "milk")));
    const b = new MemoryStore(savedText(listWith("laptop", 2_000, "eggs")));
    const texts = listItems(loadChecklist([a, b]).state).map((item) => item.text);
    expect(texts.sort()).toEqual(["eggs", "milk"]);
  });

  it("reports unreadable, with an empty checklist, when everything stored is damaged", () => {
    const state = listWith("phone", 1_000, "milk");
    const text = savedText(state);
    const a = new MemoryStore(text.slice(0, 40));
    const b = new MemoryStore("not a checklist");
    const result = loadChecklist([a, b]);
    expect(result.outcome).toBe("unreadable");
    expect(canonicalForm(result.state)).toBe(canonicalForm(emptyChecklist()));
    expect(result.copies.map((copy) => copy.status)).toEqual(["damaged", "damaged"]);
  });

  it("tells unreadable apart from fresh when one copy is damaged and the other missing", () => {
    const result = loadChecklist([new MemoryStore("junk"), new MemoryStore()]);
    expect(result.outcome).toBe("unreadable");
  });

  it("never writes: damaged copies are left exactly as they were", () => {
    const a = new MemoryStore("junk");
    const b = new MemoryStore(savedText(listWith("phone", 1_000, "milk")).slice(0, 30));
    const before = [a.read(), b.read()];
    loadChecklist([a, b]);
    expect([a.read(), b.read()]).toEqual(before);
  });

  it("lets a store's read error through instead of calling it damage", () => {
    expect(() => loadChecklist([new MemoryStore(), new BrokenStore(true)])).toThrow("disk read error");
  });

  it("needs at least one copy", () => {
    expect(() => loadChecklist([])).toThrow(RangeError);
  });
});
