import { describe, expect, it } from "vitest";
import { Cluster, type ClusterOptions } from "../src/index";
import { mulberry32 } from "./helpers/prng";

function cluster(seed: number, options: ClusterOptions = {}): Cluster {
  return new Cluster(["a", "b"], mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10, ...options });
}

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/** Let time pass until the device has been told that it is on the roster. */
function untilMember(c: Cluster, id: string): void {
  for (let elapsed = 0; elapsed < 20_000 && !c.peer(id).isMember(); elapsed += 20) c.run(20);
  expect(c.peer(id).isMember()).toBe(true);
}

/**
 * Three devices, set up so that `a` has never heard of `c`. `a` and `b` hold milk. Then `a` and `b` are cut
 * apart, and `b` admits `c` and gives it the list, so `c` holds milk and `b` is the only device that knows it.
 * Then `a` and `b` are joined again, with `c` cut off from both, and `a` removes the milk. At that point `a`
 * and `b` hold the removal, `c` holds the milk without it, and `a` still counts only itself and `b`.
 */
function aKnowsOnlyB(options: ClusterOptions = {}) {
  const c = cluster(1, options);
  c.found("a");
  c.peer("a").admit("b");
  untilMember(c, "b");
  const milk = c.peer("a").add("milk");
  c.run(1_000);
  expect(texts(c, "b")).toEqual(["milk"]);

  c.addDevice("c");
  c.network.partition([["a"], ["b", "c"]]);
  c.peer("b").admit("c");
  c.run(2_000);
  expect(texts(c, "c")).toEqual(["milk"]);
  expect(c.peer("a").members()).toEqual(["a", "b"]);

  c.network.partition([["a", "b"], ["c"]]);
  c.peer("a").remove(milk);
  return { c, milk };
}

describe("a device that has not heard of a device that holds the list", () => {
  it("is set up as described: a counts two devices, c holds the milk, and a and b are about to meet", () => {
    const { c } = aKnowsOnlyB();
    expect(c.peer("a").members()).toEqual(["a", "b"]);
    expect(c.peer("b").members()).toEqual(["a", "b", "c"]);
    expect(texts(c, "c")).toEqual(["milk"]);
    expect(c.peer("a").items()).toEqual([]);
  });

  it("hears of it from the first device it meets that does, and then waits for it as well", () => {
    const { c } = aKnowsOnlyB();
    c.run(3_000);
    expect(c.peer("a").members()).toEqual(["a", "b", "c"]);
    // Both a and b hold the removal now, and each has shown it to the other under the roster that counts three.
    expect(c.peer("b").state.items.removed.size).toBe(1);
    expect(c.peer("a").holdersOfRemoval([...c.peer("a").state.items.removed][0] as string)).toEqual(["b"]);
    expect(c.peer("a").clearable()).toEqual([]);
    expect(c.peer("b").clearable()).toEqual([]);
  });

  it("is held up for as long as the device it did not know of has not shown that it holds the removal", () => {
    const { c } = aKnowsOnlyB();
    for (let elapsed = 0; elapsed < 10_000; elapsed += 50) {
      c.run(50);
      expect(c.clearOnRosters(), `at ${elapsed} ms`).toBe(0);
    }
    expect(c.peer("a").state.items.removed.size).toBe(1);
    expect(c.peer("b").state.items.removed.size).toBe(1);
  });

  it("forgets the removal once the device is heard from, and the milk stays removed on all three", () => {
    const { c } = aKnowsOnlyB();
    c.run(3_000);
    c.network.heal();
    let forgotten = 0;
    for (let elapsed = 0; elapsed < 20_000 && forgotten < 3; elapsed += 50) {
      c.run(50);
      forgotten += c.clearOnRosters();
      // At no point does any device show the milk again.
      for (const id of ["a", "b", "c"]) expect(texts(c, id), `${id} at ${elapsed} ms`).toEqual([]);
    }
    expect(forgotten).toBe(3);
    c.run(5_000);
    for (const id of ["a", "b", "c"]) {
      expect(texts(c, id)).toEqual([]);
      expect(c.peer(id).state.items.removed.size).toBe(0);
    }
    expect(c.converged()).toBe(true);
  });

  describe("and when a caller who has not heard of it says who counts instead", () => {
    it("forgets at once, the milk stays on c and nowhere else, and the devices never agree again", () => {
      const { c } = aKnowsOnlyB();
      c.run(3_000);
      // What a caller that counts a and b only would do, with the removal shown by b under the roster both now hold.
      expect(c.peer("a").clear(["a", "b"])).toBe(1);
      expect(c.peer("b").clear(["a", "b"])).toBe(1);
      c.network.heal();
      c.run(20_000);
      expect(texts(c, "c")).toEqual(["milk"]);
      expect(texts(c, "a")).toEqual([]);
      expect(texts(c, "b")).toEqual([]);
      expect(c.converged()).toBe(false);
    });

    it("brings the milk back on every device when the devices do not remember what they forgot", () => {
      const { c } = aKnowsOnlyB({ peer: { maxCleared: 0 } });
      c.run(3_000);
      expect(c.peer("a").clear(["a", "b"])).toBe(1);
      expect(c.peer("b").clear(["a", "b"])).toBe(1);
      c.network.heal();
      c.run(20_000);
      for (const id of ["a", "b", "c"]) expect(texts(c, id), id).toEqual(["milk"]);
    });
  });
});
