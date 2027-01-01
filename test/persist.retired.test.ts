import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeSaved } from "../src/codec";
import { frontierOf } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { membersOf, retiredOf, sameMembership, unmanaged, type Membership } from "../src/roster";
import { MemoryStore, type Store } from "../src/store";

/** A membership of a roster with some of its devices retired. */
function retiring(names: string[], retired: string[]): Membership {
  return { roster: new Set(names), joining: false, ...(retired.length === 0 ? {} : { retired: new Set(retired) }) };
}

function milk(): ChecklistState {
  return addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk").state;
}

/** A store that remembers when it was written. */
function logged(inner: Store, name: string, order: string[]): Store {
  return { read: () => inner.read(), write: (text) => (order.push(name), inner.write(text)) };
}

const state = milk();
const frontier = frontierOf(state);

function pair(): [MemoryStore, MemoryStore] {
  return [new MemoryStore(), new MemoryStore()];
}

function copiesHolding(membership: Membership): [MemoryStore, MemoryStore] {
  const text = encodeSaved(state, frontier, membership);
  return [new MemoryStore(text), new MemoryStore(text)];
}

describe("saveChecklist with retired devices", () => {
  it("writes version 4 to every copy for a device that retired one, and version 3 for a roster that retired nobody", () => {
    const retired = pair();
    saveChecklist(retired, state, frontier, retiring(["laptop", "phone", "tablet"], ["tablet"]));
    const nobody = pair();
    saveChecklist(nobody, state, frontier, retiring(["laptop", "phone", "tablet"], []));
    for (const copy of retired) {
      const read = decodeChecklist(copy.read() as string);
      expect(read.ok && read.version).toBe(4);
    }
    for (const copy of nobody) {
      const read = decodeChecklist(copy.read() as string);
      expect(read.ok && read.version).toBe(3);
    }
  });

  it("reads back what was saved: the roster, the retired devices and the list", () => {
    for (const membership of [retiring(["a", "b"], ["b"]), retiring(["a", "b", "c"], ["a", "c"]), retiring(["a", "b"], ["a", "b"])]) {
      const copies = pair();
      saveChecklist(copies, state, frontier, membership);
      const loaded = loadChecklist(copies);
      expect(loaded.outcome).toBe("ok");
      expect(sameMembership(loaded.membership, membership)).toBe(true);
      expect(loaded.state.items.adds.size).toBe(1);
    }
  });

  it("lets the retired devices grow, as the roster does", () => {
    const copies = pair();
    saveChecklist(copies, state, frontier, retiring(["a", "b", "c"], []));
    saveChecklist(copies, state, frontier, retiring(["a", "b", "c"], ["b"]));
    saveChecklist(copies, state, frontier, retiring(["a", "b", "c", "d"], ["b", "c"]));
    const loaded = loadChecklist(copies);
    expect(membersOf(loaded.membership.roster)).toEqual(["a", "b", "c", "d"]);
    expect(membersOf(retiredOf(loaded.membership))).toEqual(["b", "c"]);
  });

  it("refuses a retired device that is not on the roster, before it writes anything", () => {
    const copies = pair();
    expect(() => saveChecklist(copies, state, frontier, retiring(["a", "b"], ["z"]))).toThrow(RangeError);
    expect(copies[0].read()).toBeUndefined();
    expect(copies[1].read()).toBeUndefined();
  });
});

describe("a save that would make a retired device count again", () => {
  it("is refused when it saves the roster without the retirement, and nothing is written", () => {
    const copies = copiesHolding(retiring(["laptop", "phone", "tablet"], ["tablet"]));
    const before = copies.map((copy) => copy.read());
    expect(() => saveChecklist(copies, state, frontier, retiring(["laptop", "phone", "tablet"], []))).toThrow(/retired device count again/);
    expect(copies.map((copy) => copy.read())).toEqual(before);
  });

  it("is refused when it retires a different device, or only some of the devices a copy retired", () => {
    const copies = copiesHolding(retiring(["a", "b", "c"], ["b", "c"]));
    const before = copies.map((copy) => copy.read());
    expect(() => saveChecklist(copies, state, frontier, retiring(["a", "b", "c"], ["b"]))).toThrow(RangeError);
    expect(() => saveChecklist(copies, state, frontier, retiring(["a", "b", "c"], ["a"]))).toThrow(RangeError);
    expect(copies.map((copy) => copy.read())).toEqual(before);
  });

  it("is refused when one copy retired a device that the saved membership lets count, though the other copy retired the saved one", () => {
    const copies: [MemoryStore, MemoryStore] = [
      new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["b"]))),
      new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["c"]))),
    ];
    expect(() => saveChecklist(copies, state, frontier, retiring(["a", "b", "c"], ["b"]))).toThrow(RangeError);
    expect(() => saveChecklist(copies, state, frontier, retiring(["a", "b", "c"], ["b", "c"]))).not.toThrow();
  });

  it("is refused when it saves a device that is not managed or is joining over a copy that retired a device", () => {
    for (const membership of [unmanaged(), { roster: new Set<string>(), joining: true }]) {
      const copies = copiesHolding(retiring(["a", "b"], ["b"]));
      expect(() => saveChecklist(copies, state, frontier, membership)).toThrow(RangeError);
    }
  });

  it("is allowed when the same retirement is saved again, or a bigger one, or the first one over a roster that retired nobody", () => {
    expect(() => saveChecklist(copiesHolding(retiring(["a", "b"], ["b"])), state, frontier, retiring(["a", "b"], ["b"]))).not.toThrow();
    expect(() => saveChecklist(copiesHolding(retiring(["a", "b", "c"], ["b"])), state, frontier, retiring(["a", "b", "c"], ["b", "c"]))).not.toThrow();
    expect(() => saveChecklist(copiesHolding(retiring(["a", "b"], [])), state, frontier, retiring(["a", "b"], ["b"]))).not.toThrow();
  });

  it("is allowed over a copy that is damaged, which holds nothing", () => {
    const copies: [MemoryStore, MemoryStore] = [new MemoryStore('{"format":"converge-checklist","version":4'), new MemoryStore()];
    expect(() => saveChecklist(copies, state, frontier, retiring(["a", "b"], ["b"]))).not.toThrow();
  });
});

describe("the order of the writes, with retired devices", () => {
  it("writes a copy that has not heard of the retirement before a copy that has, with the same list, frontier and roster", () => {
    const order: string[] = [];
    const retired = new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b"], ["b"])));
    const counting = new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b"], [])));
    saveChecklist([logged(retired, "retired", order), logged(counting, "counting", order)], state, frontier, retiring(["a", "b"], ["b"]));
    expect(order).toEqual(["counting", "retired"]);
  });

  it("writes a copy that retired fewer devices before one that retired more", () => {
    const order: string[] = [];
    const more = new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["b", "c"])));
    const fewer = new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["b"])));
    saveChecklist([logged(more, "more", order), logged(fewer, "fewer", order)], state, frontier, retiring(["a", "b", "c"], ["b", "c"]));
    expect(order).toEqual(["fewer", "more"]);
  });

  it("counts a copy as up to date when only the order its devices were retired in differs", () => {
    const order: string[] = [];
    const first = new MemoryStore(encodeSaved(state, frontier, { roster: new Set(["c", "b", "a"]), joining: false, retired: new Set(["c", "b"]) }));
    const second = new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["b", "c"])));
    saveChecklist([logged(first, "first", order), logged(second, "second", order)], state, frontier, retiring(["a", "b", "c"], ["b", "c"]));
    expect(order).toEqual(["first", "second"]);
  });
});

describe("loadChecklist with retired devices", () => {
  it("joins the retired devices of the copies it can read, so a retirement that only one copy holds is the device's", () => {
    const loaded = loadChecklist([
      new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["b"]))),
      new MemoryStore(encodeSaved(state, frontier, retiring(["a", "b", "c"], ["c"]))),
    ]);
    expect(membersOf(retiredOf(loaded.membership))).toEqual(["b", "c"]);
  });

  it("takes the retirement from the one copy that has it, beside a copy that retired nobody, whichever is older", () => {
    for (const reverse of [false, true]) {
      const texts = [encodeSaved(state, frontier, retiring(["a", "b"], ["b"])), encodeSaved(state, frontier, retiring(["a", "b"], []))];
      if (reverse) texts.reverse();
      const loaded = loadChecklist(texts.map((text) => new MemoryStore(text)));
      expect(membersOf(retiredOf(loaded.membership))).toEqual(["b"]);
      expect(loaded.versions.slice().sort()).toEqual([3, 4]);
    }
  });

  it("says a device retired nobody when the copies are versions 1, 2 or 3", () => {
    const loaded = loadChecklist([new MemoryStore(encodeSaved(state, frontier)), new MemoryStore(encodeSaved(state, frontier, retiring(["a"], [])))]);
    expect(retiredOf(loaded.membership).size).toBe(0);
    expect("retired" in loaded.membership).toBe(false);
  });

  it("takes nothing from a damaged copy, and so does not take a retirement from one", () => {
    const good = encodeSaved(state, frontier, retiring(["a", "b"], ["b"]));
    const damaged = encodeSaved(state, frontier, retiring(["a", "b", "c"], ["b", "c"])).replace('"retired":["b","c"]', '"retired":["c"]');
    const loaded = loadChecklist([new MemoryStore(damaged), new MemoryStore(good)]);
    expect(loaded.outcome).toBe("recovered");
    expect(membersOf(retiredOf(loaded.membership))).toEqual(["b"]);
  });
});
