import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeSaved } from "../src/codec";
import { forgottenList, sameForgotten, type Forgotten } from "../src/forgotten";
import { frontierOf } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { sameMembership, type Membership } from "../src/roster";
import { MemoryStore, type Store } from "../src/store";
import { tagOf } from "../src/orset";

const tag = (wall: number, counter = 0, node = "phone") => tagOf({ wall, counter, node });
const forgot = (...tags: string[]): Forgotten => new Set(tags);

function milk(): ChecklistState {
  return addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk").state;
}

const managed = (...names: string[]): Membership => ({ roster: new Set(names), joining: false });

/** A store that remembers when it was written. */
function logged(inner: Store, name: string, order: string[]): Store {
  return { read: () => inner.read(), write: (text) => (order.push(name), inner.write(text)) };
}

const state = milk();
const frontier = frontierOf(state);

function pair(): [MemoryStore, MemoryStore] {
  return [new MemoryStore(), new MemoryStore()];
}

function holding(forgotten: Forgotten, membership?: Membership): MemoryStore {
  return new MemoryStore(encodeSaved(state, frontier, membership, forgotten));
}

function versionOf(copy: Store): number | undefined {
  const text = copy.read();
  if (text === undefined) return undefined;
  const read = decodeChecklist(text);
  return read.ok ? read.version : undefined;
}

describe("saveChecklist with forgotten tags", () => {
  it("writes version 5 to every copy when a device forgot something, and the lowest version that holds the rest when it did not", () => {
    const forgetting = pair();
    saveChecklist(forgetting, state, frontier, undefined, forgot(tag(5)));
    expect(forgetting.map(versionOf)).toEqual([5, 5]);
    const plain = pair();
    saveChecklist(plain, state, frontier, undefined, forgot());
    expect(plain.map(versionOf)).toEqual([2, 2]);
    const roster = pair();
    saveChecklist(roster, state, frontier, managed("a", "b"));
    expect(roster.map(versionOf)).toEqual([3, 3]);
  });

  it("reads back what was saved, with the list, the frontier and the membership", () => {
    const copies = pair();
    saveChecklist(copies, state, frontier, managed("a", "b"), forgot(tag(5), tag(9, 1, "a")));
    const loaded = loadChecklist(copies);
    expect(loaded.outcome).toBe("ok");
    expect(loaded.versions).toEqual([5, 5]);
    expect(forgottenList(loaded.forgotten)).toEqual([tag(5), tag(9, 1, "a")]);
    expect(sameMembership(loaded.membership, managed("a", "b"))).toBe(true);
    expect(loaded.state.items.adds.size).toBe(1);
  });

  it("says a device forgot nothing when it did not, and for copies from before version 5", () => {
    expect(loadChecklist(pair()).forgotten.size).toBe(0);
    const old = [new MemoryStore(encodeSaved(state, frontier)), new MemoryStore(encodeSaved(state, frontier, managed("a")))];
    expect(loadChecklist(old).forgotten.size).toBe(0);
  });

  it("finds a tag that only one copy holds, as it finds a roster that only one copy holds", () => {
    const loaded = loadChecklist([holding(forgot(tag(1), tag(2))), holding(forgot(tag(2), tag(3)))]);
    expect(forgottenList(loaded.forgotten)).toEqual([tag(1), tag(2), tag(3)]);
  });

  it("loads a version 4 copy beside a version 5 one, and the next save writes both in version 5", () => {
    const four = new MemoryStore(encodeSaved(state, frontier, { roster: new Set(["a", "b"]), joining: false, retired: new Set(["b"]) }));
    const five = holding(forgot(tag(7)), { roster: new Set(["a", "b"]), joining: false, retired: new Set(["b"]) });
    const loaded = loadChecklist([four, five]);
    expect(loaded.versions).toEqual([4, 5]);
    expect(forgottenList(loaded.forgotten)).toEqual([tag(7)]);
    saveChecklist([four, five], loaded.state, loaded.frontier, loaded.membership, loaded.forgotten);
    expect([four, five].map(versionOf)).toEqual([5, 5]);
  });

  it("skips a damaged copy and reads the tags from the other", () => {
    const loaded = loadChecklist([new MemoryStore('{"format":"converge-checklist","version":5'), holding(forgot(tag(4)))]);
    expect(loaded.outcome).toBe("recovered");
    expect(forgottenList(loaded.forgotten)).toEqual([tag(4)]);
  });

  it("lets a device keep fewer tags than a copy holds, since it keeps only the newest few", () => {
    const copies = pair();
    saveChecklist(copies, state, frontier, undefined, forgot(tag(1), tag(2), tag(3)));
    expect(() => saveChecklist(copies, state, frontier, undefined, forgot(tag(2), tag(3), tag(4)))).not.toThrow();
    expect(forgottenList(loadChecklist(copies).forgotten)).toEqual([tag(2), tag(3), tag(4)]);
    // Saving none at all, as a device does that remembers nothing, is allowed too.
    saveChecklist(copies, state, frontier, undefined, forgot());
    expect(loadChecklist(copies).forgotten.size).toBe(0);
    expect(copies.map(versionOf)).toEqual([2, 2]);
  });

  it("is the tags of the last save that was complete, when every copy was written", () => {
    const copies = pair();
    for (const tags of [[tag(1)], [tag(1), tag(2)], [tag(2), tag(3)], [tag(3)]]) {
      saveChecklist(copies, state, frontier, undefined, forgot(...tags));
      expect(sameForgotten(loadChecklist(copies).forgotten, forgot(...tags))).toBe(true);
    }
  });
});

describe("the order of the writes, with forgotten tags", () => {
  it("writes a copy that lacks a tag before one that holds it, as it does for a copy that lacks a name on the roster", () => {
    const current = holding(forgot(tag(1), tag(2)));
    const behind = holding(forgot(tag(1)));
    const order: string[] = [];
    saveChecklist([logged(current, "current", order), logged(behind, "behind", order)], state, frontier, undefined, forgot(tag(1), tag(2)));
    expect(order).toEqual(["behind", "current"]);
  });

  it("writes a copy from before version 5 before one that holds tags", () => {
    const old = new MemoryStore(encodeSaved(state, frontier));
    const five = holding(forgot(tag(1)));
    const order: string[] = [];
    saveChecklist([logged(five, "five", order), logged(old, "old", order)], state, frontier, undefined, forgot(tag(1)));
    expect(order).toEqual(["old", "five"]);
  });

  it("keeps the order the copies were given in when they hold the same tags", () => {
    const a = holding(forgot(tag(1)));
    const b = holding(forgot(tag(1)));
    const order: string[] = [];
    saveChecklist([logged(a, "a", order), logged(b, "b", order)], state, frontier, undefined, forgot(tag(1)));
    expect(order).toEqual(["a", "b"]);
  });

  it("writes a damaged copy first, whatever tags the others hold", () => {
    const good = holding(forgot(tag(1)));
    const damaged = new MemoryStore("{");
    const order: string[] = [];
    saveChecklist([logged(good, "good", order), logged(damaged, "damaged", order)], state, frontier, undefined, forgot(tag(1)));
    expect(order).toEqual(["damaged", "good"]);
  });
});

describe("the tags are not the only thing a save may not lose", () => {
  it("still refuses a roster that would forget a name, with the tags passed", () => {
    const copies = [new MemoryStore(encodeSaved(state, frontier, managed("a", "b"), forgot(tag(1))))];
    expect(() => saveChecklist(copies, state, frontier, managed("a"), forgot(tag(1)))).toThrow(RangeError);
  });

  it("writes nothing when the tags are not ones the reader would accept", () => {
    const copies = pair();
    expect(() => saveChecklist(copies, state, frontier, undefined, forgot("not a tag"))).toThrow(RangeError);
    expect(copies[0].read()).toBeUndefined();
    expect(copies[1].read()).toBeUndefined();
  });
});
