import { describe, expect, it } from "vitest";
import {
  Cluster,
  decodeChecklist,
  emptyChecklist,
  emptyFrontier,
  encodeSaved,
  loadChecklist,
  saveChecklist,
  tagOf,
  unmanaged,
  type ClusterOptions,
  type Store,
} from "../src/index";
import { forgottenList } from "../src/forgotten";
import { MemoryStore } from "../src/store";
import { mulberry32 } from "./helpers/prng";

const IDS = ["a", "b", "c"];

/** A cluster whose devices save to two copies each, which the test can look at and change. */
function savingCluster(seed: number, options: ClusterOptions = {}) {
  const stores = new Map<string, MemoryStore[]>();
  const c = new Cluster(IDS, mulberry32(seed), {
    gossipEvery: 20,
    minDelay: 1,
    maxDelay: 10,
    storage: (id) => {
      const copies = [new MemoryStore(), new MemoryStore()];
      stores.set(id, copies);
      return copies;
    },
    ...options,
  });
  return { c, stores: (id: string): Store[] => stores.get(id) as Store[] };
}

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/** Let time pass and have the devices on the roster forget what they can, until none of them holds a removal. */
function settle(c: Cluster, roster: readonly string[], limitMs = 20_000): boolean {
  for (let elapsed = 0; elapsed <= limitMs; elapsed += 50) {
    if (roster.every((id) => c.peer(id).state.items.removed.size === 0)) return true;
    c.run(50);
    c.clear(roster);
  }
  return false;
}

/**
 * The device `c` is cut off holding milk while the others remove it, and `a` and `b` forget the removal because
 * they were told not to wait for `c`. This is the wrong roster of `cluster.clear.test.ts`, and it is what the memory
 * of what was forgotten is for: `c` still holds the add, and nothing on `a` and `b` says it is not alive.
 */
function cutOffHoldingMilk(options: ClusterOptions = {}) {
  const made = savingCluster(7, options);
  const { c } = made;
  const milk = c.peer("a").add("milk");
  c.runUntilConverged(5_000);
  c.network.partition([["a", "b"], ["c"]]);
  c.peer("a").remove(milk);
  c.run(2_000);
  expect(settle(c, ["a", "b"])).toBe(true);
  return { ...made, milk };
}

function savedVersions(copies: Store[]): readonly (number | undefined)[] {
  return loadChecklist(copies).versions;
}

describe("a Cluster that saves what its devices forgot", () => {
  it("writes version 5 to the copies of a device that forgot, naming what it forgot, and leaves the others as they were", () => {
    const { c, stores } = cutOffHoldingMilk();
    for (const id of ["a", "b"]) {
      expect(savedVersions(stores(id)), id).toEqual([5, 5]);
      const loaded = loadChecklist(stores(id));
      expect(forgottenList(loaded.forgotten)).toEqual(forgottenList(c.peer(id).forgotten()));
      expect(loaded.forgotten.size).toBe(1);
    }
    // The device that forgot nothing saves what it always saved.
    expect(savedVersions(stores("c"))).toEqual([2, 2]);
  });

  it("saves the tags in the same document as the smaller list, so that no copy has one without the other", () => {
    const { c, stores } = cutOffHoldingMilk();
    for (const copy of stores("a")) {
      const read = decodeChecklist(copy.read() as string);
      if (!read.ok) throw new Error(read.error);
      expect(read.state.items.removed.size).toBe(0);
      expect(read.state.items.adds.size).toBe(0);
      expect(read.forgotten.size).toBe(1);
    }
    expect(c.peer("a").forgotten().size).toBe(1);
  });

  it("makes a device that restarts go on turning away the add of a removal it forgot, when the other device is joined again", () => {
    const { c } = cutOffHoldingMilk();
    c.restart("a");
    c.restart("b");
    expect(c.peer("a").forgotten().size).toBe(1);
    c.network.heal();
    c.run(20_000);
    expect(texts(c, "a")).toEqual([]);
    expect(texts(c, "b")).toEqual([]);
    // As before the restart, the device that was cut off holds the item alone: the roster that left it out was wrong.
    expect(texts(c, "c")).toEqual(["milk"]);
  });

  it("brings the item back to every device when the restarted devices have lost what they forgot, which is what the saved tags prevent", () => {
    const { c, stores } = cutOffHoldingMilk();
    for (const id of ["a", "b"]) {
      // Save the list again as it is, with no tags, as a device would that did not save them.
      const loaded = loadChecklist(stores(id));
      saveChecklist(stores(id), loaded.state, loaded.frontier, loaded.membership);
      expect(loadChecklist(stores(id)).forgotten.size).toBe(0);
      c.restart(id);
    }
    c.network.heal();
    c.run(20_000);
    for (const id of IDS) expect(texts(c, id), id).toEqual(["milk"]);
  });

  it("keeps what a device forgot through several restarts, and through the next things it forgets", () => {
    const { c, stores, milk } = cutOffHoldingMilk();
    c.restart("a");
    c.restart("a");
    const eggs = c.peer("a").add("eggs");
    c.run(500);
    c.peer("b").remove(eggs);
    c.run(2_000);
    expect(settle(c, ["a", "b"])).toBe(true);
    expect(c.peer("a").forgotten().size).toBe(2);
    c.restart("a");
    expect(c.peer("a").forgotten().size).toBe(2);
    expect(loadChecklist(stores("a")).forgotten.size).toBe(2);
    expect(milk).toBeTruthy();
  });

  it("does not keep more than a device may remember, in memory or in its copies", () => {
    const { c, stores } = savingCluster(11, { peer: { maxCleared: 2 } });
    const roster = ["a", "b"];
    const ids = ["milk", "eggs", "bread", "rice"].map((text) => c.peer("a").add(text));
    c.runUntilConverged(5_000);
    for (const id of ids) c.peer("a").remove(id);
    c.run(2_000);
    for (let i = 0; i < 100 && !roster.every((id) => c.peer(id).state.items.removed.size === 0); i++) {
      c.run(50);
      c.clear(roster);
    }
    for (const id of roster) {
      expect(c.peer(id).forgotten().size, id).toBe(2);
      expect(loadChecklist(stores(id)).forgotten.size, id).toBe(2);
    }
  });
});

/**
 * Three devices that count each other, the tablet cut off holding the milk that the phone removed, and the phone and the
 * laptop told to forget the removal on a roster that leaves the tablet out, as in `cutOffHoldingMilk`, but on devices that
 * hold a roster, so that the roster can change after they forgot.
 */
function tabletLeftOut(seed: number) {
  const copies = new Map<string, Store[]>();
  const storage: ClusterOptions["storage"] = (id) => {
    if (!copies.has(id)) copies.set(id, [new MemoryStore(), new MemoryStore()]);
    return copies.get(id) as Store[];
  };
  const c = new Cluster(["phone", "laptop", "tablet"], mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, storage });
  c.found("phone");
  c.peer("phone").admit("laptop");
  c.peer("phone").admit("tablet");
  const milk = c.peer("phone").add("milk");
  c.run(3_000);
  expect(c.converged()).toBe(true);
  c.network.partition([["phone", "laptop"], ["tablet"]]);
  c.peer("phone").remove(milk);
  c.run(3_000);
  expect(c.clear(["phone", "laptop"])).toBe(2);
  expect(c.peer("phone").forgotten().size).toBe(1);
  return { c, stored: (id: string) => loadChecklist(copies.get(id) as Store[]) };
}

describe("a Cluster whose roster changes after a device forgot", () => {
  it("keeps the tags in the copies of the device that admits another, and the device that restarts still turns the add away", () => {
    const { c, stored } = tabletLeftOut(5);
    c.join("watch", "phone");
    expect(stored("phone").forgotten.size).toBe(1);
    expect(stored("phone").versions).toEqual([5, 5]);
    expect(stored("phone").membership.roster.has("watch")).toBe(true);
    c.restart("phone");
    expect(c.peer("phone").forgotten().size).toBe(1);
    c.network.heal();
    c.run(20_000);
    expect(texts(c, "phone")).toEqual([]);
    expect(texts(c, "laptop")).toEqual([]);
    expect(texts(c, "tablet")).toEqual(["milk"]);
  });

  it("keeps the tags in the copies of the device that retires another", () => {
    const { c, stored } = tabletLeftOut(6);
    expect(c.retire("laptop", "tablet")).toBe(true);
    expect(stored("laptop").forgotten.size).toBe(1);
    expect(stored("laptop").versions).toEqual([5, 5]);
    expect(stored("laptop").membership.retired?.has("tablet")).toBe(true);
    c.restart("laptop");
    expect(c.peer("laptop").forgotten().size).toBe(1);
    expect(c.peer("laptop").members()).toEqual(["laptop", "phone"]);
  });
});

describe("a Cluster that adds a device whose copies already hold a memory", () => {
  it("keeps it in the copies and in the device, and does not write them without it", () => {
    const tag = tagOf({ wall: 500, counter: 0, node: "phone" });
    const copies = new Map<string, Store[]>();
    const c = new Cluster(["phone"], mulberry32(3), {
      gossipEvery: 20,
      minDelay: 1,
      maxDelay: 10,
      storage: (id) => {
        const text = id === "watch" ? encodeSaved(emptyChecklist(), emptyFrontier(), unmanaged(), new Set([tag])) : undefined;
        const held: Store[] = [new MemoryStore(text), new MemoryStore(text)];
        copies.set(id, held);
        return held;
      },
    });
    c.found("phone");
    const watch = c.addDevice("watch");
    expect(watch.forgotten().has(tag)).toBe(true);
    const saved = loadChecklist(copies.get("watch") as Store[]);
    expect(saved.forgotten.has(tag)).toBe(true);
    expect(saved.membership.joining).toBe(true);
    expect(saved.versions).toEqual([5, 5]);
  });
});
