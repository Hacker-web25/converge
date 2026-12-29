import { describe, expect, it } from "vitest";
import { Cluster, type ClusterOptions } from "../src/index";
import { mulberry32 } from "./helpers/prng";

const IDS = ["a", "b", "c"];

function cluster(ids: readonly string[], seed: number, options: ClusterOptions = {}): Cluster {
  return new Cluster(ids, mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, ...options });
}

/** How many removals the devices on the roster hold between them. */
function removals(c: Cluster, roster: readonly string[]): number {
  return roster.reduce((sum, id) => sum + c.peer(id).state.items.removed.size, 0);
}

/**
 * Let time pass and have the devices on the roster forget what they can, over and over, until they agree
 * and none holds a removal. Returns how long that took, or undefined if it never happened in `limitMs`.
 */
function settle(c: Cluster, roster: readonly string[], limitMs = 20_000): number | undefined {
  for (let elapsed = 0; elapsed <= limitMs; elapsed += 50) {
    if (removals(c, roster) === 0 && roster.every((id) => c.peer(id).digest() === c.peer(roster[0] as string).digest())) {
      return elapsed;
    }
    c.run(50);
    c.clear(roster);
  }
  return undefined;
}

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

describe("Cluster.clear", () => {
  it("makes every device forget the removals that all of them hold, and the devices go on agreeing", () => {
    const c = cluster(IDS, 1);
    const milk = c.peer("a").add("milk");
    c.peer("a").add("eggs");
    c.runUntilConverged(5_000);
    c.peer("b").remove(milk);
    expect(c.runUntilConverged(5_000)).not.toBeUndefined();
    const before = texts(c, "a");

    expect(settle(c, IDS)).not.toBeUndefined();
    // The devices that forgot first told the others that they had held the removal, which is how the last one could.
    expect(c.sentByKind.cleared).toBeGreaterThan(0);
    for (const id of IDS) {
      expect(c.peer(id).state.items.removed.size).toBe(0);
      expect(texts(c, id)).toEqual(before);
    }
    // The item can still be brought back on any of them, with its text.
    c.peer("c").restore(milk);
    c.runUntilConverged(5_000);
    expect(texts(c, "a").sort()).toEqual(["eggs", "milk"]);
  });

  it("says how many removals were forgotten, each device's own counted, and none the second time", () => {
    const c = cluster(IDS, 3);
    const milk = c.peer("a").add("milk");
    c.runUntilConverged(5_000);
    c.peer("b").remove(milk);
    expect(c.runUntilConverged(5_000)).not.toBeUndefined();
    // Every pair has now greeted with the same list, so each device knows the others hold the removal.
    c.run(1_000);
    expect(c.clear(IDS)).toBe(3);
    expect(c.clear(IDS)).toBe(0);
  });

  it("stops sending anything but greetings once everything is forgotten", () => {
    const c = cluster(IDS, 2);
    const milk = c.peer("a").add("milk");
    c.runUntilConverged(5_000);
    c.peer("b").remove(milk);
    expect(settle(c, IDS)).not.toBeUndefined();
    c.run(1_000);
    const states = c.sentByKind.state;
    const notices = c.sentByKind.cleared;
    c.run(5_000);
    expect(c.sentByKind.state).toBe(states);
    expect(c.sentByKind.cleared).toBe(notices);
    expect(c.sentByKind.hello).toBeGreaterThan(0);
  });

  it("forgets nothing while a device on the roster has not shown that it holds the removal", () => {
    const c = cluster(IDS, 3);
    const milk = c.peer("a").add("milk");
    c.runUntilConverged(5_000);
    c.network.partition([["a", "b"], ["c"]]);
    c.peer("a").remove(milk);
    c.run(2_000);
    expect(c.peer("b").state.items.removed.size).toBe(1);
    expect(texts(c, "c")).toEqual(["milk"]);

    // The device that is cut off still holds milk and has not heard of the removal.
    expect(c.clear(IDS)).toBe(0);
    c.run(2_000);
    expect(c.clear(IDS)).toBe(0);
    expect(c.peer("a").state.items.removed.size).toBe(1);

    // Once it is back it hears of the removal, shows that it holds it, and the others can forget it.
    c.network.heal();
    expect(settle(c, IDS)).not.toBeUndefined();
    for (const id of IDS) expect(texts(c, id)).toEqual([]);
  });

  it("waits for a device that never comes back, unless it is left off the roster", () => {
    const c = cluster(["a", "b", "c", "gone"], 4);
    const milk = c.peer("a").add("milk");
    c.runUntilConverged(5_000);
    c.network.partition([["a", "b", "c"], ["gone"]]);
    c.peer("b").remove(milk);
    c.run(5_000);

    const everyone = ["a", "b", "c", "gone"];
    expect(c.clear(everyone)).toBe(0);
    c.run(5_000);
    expect(c.clear(everyone)).toBe(0);
    expect(removals(c, IDS)).toBe(3);

    // Whoever calls clear says who counts. Without the device that is gone, the others can go on.
    expect(settle(c, IDS)).not.toBeUndefined();
    expect(removals(c, IDS)).toBe(0);
    for (const id of IDS) expect(texts(c, id)).toEqual([]);
  });

  it("gives a device that starts empty after the others have forgotten the list, without the removals", () => {
    const c = cluster(["a", "b", "c", "late"], 5);
    const milk = c.peer("a").add("milk");
    c.peer("a").add("eggs");
    c.network.partition([["a", "b", "c"], ["late"]]);
    c.run(2_000);
    c.peer("b").remove(milk);
    expect(settle(c, IDS)).not.toBeUndefined();

    c.network.heal();
    expect(c.runUntilConverged(20_000)).not.toBeUndefined();
    const late = c.peer("late");
    expect(late.state.items.removed.size).toBe(0);
    expect(late.state.items.adds.size).toBe(1);
    expect(late.digest()).toBe(c.peer("a").digest());
    expect(texts(c, "late")).toEqual(["eggs"]);
    // The removed item is there to restore, since its registers travelled.
    late.restore(milk);
    expect(texts(c, "late").sort()).toEqual(["eggs", "milk"]);
  });

  it("is settled over a network that loses, repeats and reorders messages", () => {
    for (let seed = 0; seed < 8; seed++) {
      const c = cluster(IDS, 100 + seed, { dropRate: 0.3, duplicateRate: 0.3, maxDelay: 200 });
      const ids = [0, 1, 2, 3].map((n) => c.peer(IDS[n % 3] as string).add(`item ${n}`));
      c.runUntilConverged(20_000);
      c.peer("b").remove(ids[0] as string);
      c.peer("c").remove(ids[1] as string);
      c.peer("a").remove(ids[3] as string);
      expect(settle(c, IDS, 60_000), `seed ${seed}`).not.toBeUndefined();
      expect(texts(c, "a"), `seed ${seed}`).toEqual(["item 2"]);
    }
  });
});

describe("a roster that leaves out a device that has not seen a removal", () => {
  /** The device `c` is cut off holding milk, and the others forget its removal because they were told not to wait for it. */
  function wrongRoster(options: ClusterOptions = {}) {
    const c = cluster(IDS, 7, options);
    const milk = c.peer("a").add("milk");
    c.runUntilConverged(5_000);
    c.network.partition([["a", "b"], ["c"]]);
    c.peer("a").remove(milk);
    c.run(2_000);
    expect(settle(c, ["a", "b"])).not.toBeUndefined();
    c.network.heal();
    c.run(20_000);
    return { c, milk };
  }

  it("does not bring the item back to the devices that forgot, but leaves the other device out of step for good", () => {
    const { c } = wrongRoster();
    expect(texts(c, "a")).toEqual([]);
    expect(texts(c, "b")).toEqual([]);
    expect(texts(c, "c")).toEqual(["milk"]);
    expect(c.converged()).toBe(false);
  });

  it("brings the item back to every device if they did not remember what they forgot", () => {
    const { c } = wrongRoster({ peer: { maxCleared: 0 } });
    for (const id of IDS) expect(texts(c, id)).toEqual(["milk"]);
    expect(c.converged()).toBe(true);
  });
});
