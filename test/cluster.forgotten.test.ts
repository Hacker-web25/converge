import { describe, expect, it } from "vitest";
import { Cluster, decodeChecklist, saveChecklist, loadChecklist, type ClusterOptions, type Store } from "../src/index";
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
