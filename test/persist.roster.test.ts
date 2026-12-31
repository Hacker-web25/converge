import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist, encodeSaved } from "../src/codec";
import { emptyFrontier, frontierOf } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { emptyRoster, isUnmanaged, membersOf, sameMembership, unmanaged, type Membership } from "../src/roster";
import { MemoryStore, type Store } from "../src/store";
import { V1_MILK } from "./helpers/v1-documents";

const managed = (...names: string[]): Membership => ({ roster: new Set(names), joining: false });
const joining: Membership = { roster: emptyRoster(), joining: true };

function milk(): ChecklistState {
  return addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "milk").state;
}

/** A store that remembers when it was written. */
function logged(inner: Store, name: string, order: string[]): Store {
  return { read: () => inner.read(), write: (text) => (order.push(name), inner.write(text)) };
}

function pair(): [MemoryStore, MemoryStore] {
  return [new MemoryStore(), new MemoryStore()];
}

describe("saveChecklist with a membership", () => {
  it("writes version 3 to every copy for a device that has a roster, and for one that is joining", () => {
    const state = milk();
    for (const membership of [managed("laptop", "phone"), joining]) {
      const copies = pair();
      saveChecklist(copies, state, frontierOf(state), membership);
      for (const copy of copies) {
        const read = decodeChecklist(copy.read() as string);
        expect(read.ok && read.version).toBe(3);
      }
    }
  });

  it("writes version 2, as it always did, for a device that is not managed, with or without the argument", () => {
    const state = milk();
    const without = pair();
    saveChecklist(without, state);
    const explicit = pair();
    saveChecklist(explicit, state, frontierOf(state), unmanaged());
    for (const copy of [...without, ...explicit]) {
      const read = decodeChecklist(copy.read() as string);
      expect(read.ok && read.version).toBe(2);
    }
    expect(without[0].read()).toBe(explicit[0].read());
  });

  it("reads back what was saved, with the list and the frontier", () => {
    const state = milk();
    for (const membership of [unmanaged(), joining, managed("laptop", "phone"), managed("phone")]) {
      const copies = pair();
      saveChecklist(copies, state, frontierOf(state), membership);
      const loaded = loadChecklist(copies);
      expect(loaded.outcome).toBe("ok");
      expect(sameMembership(loaded.membership, membership)).toBe(true);
      expect(loaded.state.items.adds.size).toBe(1);
    }
  });

  it("saves the roster of a device that has nothing else yet, as a device that is joining is when it starts", () => {
    const copies = pair();
    saveChecklist(copies, emptyChecklist(), emptyFrontier(), joining);
    const loaded = loadChecklist(copies);
    expect(loaded.outcome).toBe("ok");
    expect(loaded.membership.joining).toBe(true);
    expect(loaded.state.fields.size).toBe(0);
  });

  it("writes the same text to both copies, and the same text again when saved again", () => {
    const state = milk();
    const copies = pair();
    saveChecklist(copies, state, frontierOf(state), managed("a", "b"));
    const first = copies[0].read();
    expect(copies[1].read()).toBe(first);
    saveChecklist(copies, state, frontierOf(state), managed("a", "b"));
    expect(copies[0].read()).toBe(first);
  });

  it("lets the roster grow, and a device that is joining take a roster", () => {
    const state = milk();
    const copies = pair();
    saveChecklist(copies, state, frontierOf(state), joining);
    saveChecklist(copies, state, frontierOf(state), managed("laptop", "phone"));
    saveChecklist(copies, state, frontierOf(state), managed("laptop", "phone", "tablet"));
    expect(membersOf(loadChecklist(copies).membership.roster)).toEqual(["laptop", "phone", "tablet"]);
    expect(loadChecklist(copies).membership.joining).toBe(false);
  });

  it("refuses a membership that cannot be a device's, before it writes anything", () => {
    const copies = pair();
    expect(() => saveChecklist(copies, milk(), undefined, { roster: new Set(["a"]), joining: true })).toThrow(RangeError);
    expect(copies[0].read()).toBeUndefined();
    expect(copies[1].read()).toBeUndefined();
  });
});

describe("a save that would forget the roster", () => {
  const state = milk();
  const frontier = frontierOf(state);

  function copiesHolding(membership: Membership): [MemoryStore, MemoryStore] {
    const text = encodeSaved(state, frontier, membership);
    return [new MemoryStore(text), new MemoryStore(text)];
  }

  it("is refused when it takes a name off the roster, and nothing is written", () => {
    const copies = copiesHolding(managed("laptop", "phone"));
    const before = copies.map((copy) => copy.read());
    expect(() => saveChecklist(copies, state, frontier, managed("phone"))).toThrow(/forget the roster/);
    expect(copies.map((copy) => copy.read())).toEqual(before);
  });

  it("is refused when it saves a device that is not managed over a roster, or over a device that is joining", () => {
    for (const held of [managed("phone"), joining]) {
      const copies = copiesHolding(held);
      const before = copies.map((copy) => copy.read());
      expect(() => saveChecklist(copies, state, frontier), "no membership").toThrow(RangeError);
      expect(() => saveChecklist(copies, state, frontier, unmanaged()), "not managed").toThrow(RangeError);
      expect(copies.map((copy) => copy.read())).toEqual(before);
    }
  });

  it("is refused when one copy holds a name that the saved roster lacks, though the other holds more of the saved one", () => {
    const copies: [MemoryStore, MemoryStore] = [
      new MemoryStore(encodeSaved(state, frontier, managed("a", "b"))),
      new MemoryStore(encodeSaved(state, frontier, managed("a", "c"))),
    ];
    expect(() => saveChecklist(copies, state, frontier, managed("a", "b"))).toThrow(RangeError);
    expect(() => saveChecklist(copies, state, frontier, managed("a", "b", "c"))).not.toThrow();
  });

  it("is allowed when the same roster is saved again, or a bigger one, or a roster over a device that was joining", () => {
    expect(() => saveChecklist(copiesHolding(managed("a")), state, frontier, managed("a"))).not.toThrow();
    expect(() => saveChecklist(copiesHolding(managed("a")), state, frontier, managed("a", "b"))).not.toThrow();
    expect(() => saveChecklist(copiesHolding(joining), state, frontier, managed("a"))).not.toThrow();
    expect(() => saveChecklist(copiesHolding(joining), state, frontier, joining)).not.toThrow();
  });

  it("is allowed over a copy that is damaged, which holds nothing", () => {
    const copies: [MemoryStore, MemoryStore] = [new MemoryStore('{"format":"converge-checklist","version":3'), new MemoryStore()];
    expect(() => saveChecklist(copies, state, frontier)).not.toThrow();
  });

  it("is allowed over a device that is not managed, whatever the copies hold of the list", () => {
    const copies = copiesHolding(unmanaged());
    expect(() => saveChecklist(copies, state, frontier, joining)).not.toThrow();
  });
});

describe("the order of the writes, with a membership", () => {
  const state = milk();
  const frontier = frontierOf(state);

  it("writes a copy whose roster is behind before a copy that is up to date, with the same list and frontier", () => {
    const order: string[] = [];
    const current = new MemoryStore(encodeSaved(state, frontier, managed("a", "b")));
    const old = new MemoryStore(encodeSaved(state, frontier, managed("a")));
    saveChecklist([logged(current, "current", order), logged(old, "behind", order)], state, frontier, managed("a", "b"));
    expect(order).toEqual(["behind", "current"]);
  });

  it("writes a copy that says the device was joining before one that holds the roster", () => {
    const order: string[] = [];
    const roster = new MemoryStore(encodeSaved(state, frontier, managed("a", "b")));
    const waiting = new MemoryStore(encodeSaved(state, frontier, joining));
    saveChecklist([logged(roster, "roster", order), logged(waiting, "joining", order)], state, frontier, managed("a", "b"));
    expect(order).toEqual(["joining", "roster"]);
  });

  it("writes a copy in version 2 before a copy in version 3 that holds a roster, with the same list and frontier", () => {
    const order: string[] = [];
    const three = new MemoryStore(encodeSaved(state, frontier, managed("a")));
    const two = new MemoryStore(encodeSaved(state, frontier));
    saveChecklist([logged(three, "three", order), logged(two, "two", order)], state, frontier, managed("a"));
    expect(order).toEqual(["two", "three"]);
  });

  it("counts a copy as up to date when only the order its roster was admitted in differs", () => {
    const order: string[] = [];
    const first = new MemoryStore(encodeSaved(state, frontier, { roster: new Set(["b", "a"]), joining: false }));
    const second = new MemoryStore(encodeSaved(state, frontier, managed("a", "b")));
    saveChecklist([logged(first, "first", order), logged(second, "second", order)], state, frontier, managed("a", "b"));
    expect(order).toEqual(["first", "second"]);
  });

  it("keeps the order it was given when every copy holds the same membership", () => {
    const order: string[] = [];
    const copies = ["one", "two", "three"].map((name) => logged(new MemoryStore(encodeSaved(state, frontier, managed("a"))), name, order));
    saveChecklist(copies, state, frontier, managed("a"));
    expect(order).toEqual(["one", "two", "three"]);
  });

  it("writes a damaged or missing copy first, as it did without a membership", () => {
    const order: string[] = [];
    const good = new MemoryStore(encodeSaved(state, frontier, managed("a")));
    saveChecklist([logged(good, "good", order), logged(new MemoryStore("junk"), "damaged", order), logged(new MemoryStore(), "missing", order)], state, frontier, managed("a"));
    expect(order).toEqual(["damaged", "missing", "good"]);
  });
});

describe("loadChecklist with a membership", () => {
  const state = milk();
  const frontier = frontierOf(state);

  it("says a device that was never saved is not managed", () => {
    const loaded = loadChecklist(pair());
    expect(loaded.outcome).toBe("fresh");
    expect(isUnmanaged(loaded.membership)).toBe(true);
  });

  it("says a device whose copies are version 1 or version 2 is not managed", () => {
    expect(isUnmanaged(loadChecklist([new MemoryStore(V1_MILK)]).membership)).toBe(true);
    expect(isUnmanaged(loadChecklist([new MemoryStore(encodeSaved(state, frontier))]).membership)).toBe(true);
    expect(isUnmanaged(loadChecklist([new MemoryStore(encodeChecklist(state))]).membership)).toBe(true);
  });

  it("joins the rosters of the copies it can read, so a roster that only one copy holds is the device's", () => {
    const loaded = loadChecklist([
      new MemoryStore(encodeSaved(state, frontier, managed("a", "b"))),
      new MemoryStore(encodeSaved(state, frontier, managed("a", "c"))),
    ]);
    expect(membersOf(loaded.membership.roster)).toEqual(["a", "b", "c"]);
  });

  it("takes the roster from the one copy that has it, beside a copy from before there were rosters", () => {
    const loaded = loadChecklist([new MemoryStore(encodeSaved(state, frontier)), new MemoryStore(encodeSaved(state, frontier, managed("a")))]);
    expect(membersOf(loaded.membership.roster)).toEqual(["a"]);
    expect(loaded.versions).toEqual([2, 3]);
  });

  it("says a device is no longer joining when one copy holds a roster, whichever copy is older", () => {
    for (const order of [0, 1]) {
      const texts = [encodeSaved(state, frontier, joining), encodeSaved(state, frontier, managed("a", "b"))];
      if (order === 1) texts.reverse();
      const loaded = loadChecklist(texts.map((text) => new MemoryStore(text)));
      expect(loaded.membership.joining).toBe(false);
      expect(membersOf(loaded.membership.roster)).toEqual(["a", "b"]);
    }
  });

  it("says a device is joining when a readable copy says so and no copy holds a roster, though the other copy is damaged or missing", () => {
    for (const other of [new MemoryStore("junk"), new MemoryStore()]) {
      const loaded = loadChecklist([new MemoryStore(encodeSaved(state, frontier, joining)), other]);
      expect(loaded.membership.joining).toBe(true);
      expect(loaded.membership.roster.size).toBe(0);
    }
  });

  it("takes nothing from a damaged copy", () => {
    const good = encodeSaved(state, frontier, managed("a"));
    const damaged = encodeSaved(state, frontier, managed("a", "b")).replace('"b"', '"c"');
    const loaded = loadChecklist([new MemoryStore(damaged), new MemoryStore(good)]);
    expect(loaded.outcome).toBe("recovered");
    expect(membersOf(loaded.membership.roster)).toEqual(["a"]);
  });

  it("reports the version of each copy, which is 3 for a copy that holds a membership", () => {
    const copies = pair();
    saveChecklist(copies, state, frontier, managed("a"));
    expect(loadChecklist(copies).versions).toEqual([3, 3]);
  });

  it("gives the same membership when the same copies are read again", () => {
    const copies = pair();
    saveChecklist(copies, state, frontier, managed("a"));
    const first = loadChecklist(copies).membership;
    expect(sameMembership(first, loadChecklist(copies).membership)).toBe(true);
  });
});
