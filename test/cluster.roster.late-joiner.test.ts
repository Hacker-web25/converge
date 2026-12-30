import { describe, expect, it } from "vitest";
import { Cluster, HybridClock, Peer, type ClusterOptions } from "../src/index";
import { mulberry32 } from "./helpers/prng";

function cluster(ids: readonly string[], seed: number, options: ClusterOptions = {}): Cluster {
  return new Cluster(ids, mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, ...options });
}

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/** Let the devices forget what they can, over and over, until none holds a removal. */
function forgetAll(c: Cluster, limitMs = 30_000): void {
  for (let elapsed = 0; elapsed < limitMs; elapsed += 50) {
    c.run(50);
    c.clearOnRosters();
    if (c.peers.every((peer) => peer.state.items.removed.size === 0)) return;
  }
  throw new Error("the devices did not forget everything");
}

/** Two devices that share milk and eggs, remove the milk and forget the removal. */
function twoThatForgot(options: ClusterOptions = {}) {
  const c = cluster(["a"], 1, options);
  c.found("a");
  c.join("b", "a");
  const milk = c.peer("a").add("milk");
  c.peer("a").add("eggs");
  c.run(3_000);
  c.peer("b").remove(milk);
  forgetAll(c);
  return { c, milk };
}

describe("a device that joins after the removals were forgotten", () => {
  it("is given the list as the others show it, with no removal in it", () => {
    const { c } = twoThatForgot();
    c.join("c", "a");
    c.run(3_000);
    expect(texts(c, "c")).toEqual(["eggs"]);
    expect(c.peer("c").state.items.removed.size).toBe(0);
    expect(c.converged()).toBe(true);
  });

  it("is given the removed item's registers too, so that it can bring the item back for everyone", () => {
    const { c, milk } = twoThatForgot();
    c.join("c", "a");
    c.run(3_000);
    expect(c.peer("c").state.fields.get(milk)?.text.value).toBe("milk");
    c.peer("c").restore(milk);
    c.run(3_000);
    for (const id of ["a", "b", "c"]) expect(texts(c, id).sort(), id).toEqual(["eggs", "milk"]);
  });

  it("is then waited for, like any device on the roster, before the next removal is forgotten", () => {
    const { c } = twoThatForgot();
    c.join("c", "a");
    c.run(3_000);
    const eggs = c.peer("c").items()[0]!.id;
    c.network.partition([["a", "b"], ["c"]]);
    c.peer("a").remove(eggs);
    for (let elapsed = 0; elapsed < 6_000; elapsed += 50) {
      c.run(50);
      expect(c.clearOnRosters()).toBe(0);
    }
    c.network.heal();
    forgetAll(c);
    for (const id of ["a", "b", "c"]) expect(texts(c, id)).toEqual([]);
  });

  it("can write at once, and what it writes reaches the others", () => {
    const { c } = twoThatForgot();
    c.join("c", "a");
    c.peer("c").add("tea");
    c.run(3_000);
    for (const id of ["a", "b", "c"]) expect(texts(c, id).sort(), id).toEqual(["eggs", "tea"]);
  });
});

describe("a device that is not on the roster and holds a list from before the removal", () => {
  it("is turned away by the devices that count, so it cannot bring the milk back", () => {
    const { c } = twoThatForgot();
    // What a device that was cut off, and never counted, holds: the milk alive, as it was before the removal.
    const old = cluster(["old"], 2);
    old.peer("old").add("milk");
    for (const id of ["a", "b"]) {
      c.peer(id).receive("old", { kind: "state", state: old.peer("old").state, reply: true });
      c.peer(id).receive("old", { kind: "slice", count: 8, buckets: [0, 1, 2, 3, 4, 5, 6, 7], state: old.peer("old").state });
    }
    c.run(3_000);
    expect(texts(c, "a")).toEqual(["eggs"]);
    expect(texts(c, "b")).toEqual(["eggs"]);
  });
});

describe("a device that is admitted holding an old list of its own", () => {
  /**
   * Two unmanaged devices share milk and eggs. `a` removes the milk while `old` is cut off, and then founds a roster of
   * its own, alone on it, so it forgets the removal at once. `old` still holds the milk, alive.
   */
  function oldListAndAForgotten(options: ClusterOptions = {}) {
    const c = cluster(["a", "old"], 3, options);
    const milk = c.peer("a").add("milk");
    c.peer("a").add("eggs");
    c.run(2_000);
    expect(texts(c, "old").sort()).toEqual(["eggs", "milk"]);
    c.network.partition([["a"], ["old"]]);
    c.peer("a").remove(milk);
    c.found("a");
    expect(c.peer("a").clear()).toBe(1);
    return c;
  }

  it("brings back, on the device that forgot, whatever it holds that was forgotten, when the others do not remember", () => {
    const c = oldListAndAForgotten({ peer: { maxCleared: 0 } });
    c.network.heal();
    c.peer("a").admit("old");
    c.run(5_000);
    expect(texts(c, "a").sort()).toEqual(["eggs", "milk"]);
    expect(texts(c, "old").sort()).toEqual(["eggs", "milk"]);
  });

  it("is turned away for what it holds that was forgotten, which the device remembers, and it keeps the item the others never show", () => {
    const c = oldListAndAForgotten();
    c.network.heal();
    c.peer("a").admit("old");
    c.run(20_000);
    expect(texts(c, "a")).toEqual(["eggs"]);
    expect(texts(c, "old").sort()).toEqual(["eggs", "milk"]);
    expect(c.converged()).toBe(false);
  });

  it("is refused by the device itself when it is made to join, which is the rule the admitting device has to keep", () => {
    const c = oldListAndAForgotten();
    const state = c.peer("old").state;
    expect(() => new Peer("old", new HybridClock("old", () => 0), () => {}, { joining: true, state })).toThrow(/starts with no list/);
  });
});
