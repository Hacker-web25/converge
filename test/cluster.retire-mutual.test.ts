import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { mulberry32 } from "./helpers/prng";

const texts = (c: Cluster, id: string) => c.peer(id).items().map((item) => item.text);

/** Three devices that count each other and share a list, and are then cut into {a} and {b, c}. */
function split(seed: number) {
  const c = new Cluster(["a", "b", "c"], mulberry32(seed), { gossipEvery: 20, minDelay: 1, maxDelay: 10 });
  c.found("a");
  c.peer("a").admit("b");
  c.peer("a").admit("c");
  c.peer("a").add("milk");
  c.run(3_000);
  c.network.partition([["a"], ["b", "c"]]);
  return c;
}

describe("two sides that each retire the other while they are cut off", () => {
  it("each hears nothing from the other once they meet: what a retirement says is believed from a device that counts, and neither does", () => {
    const c = split(1);
    c.retire("a", "b");
    c.retire("a", "c");
    c.retire("b", "a");
    c.run(1_000);
    expect(c.peer("a").members()).toEqual(["a"]);
    expect(c.peer("b").members()).toEqual(["b", "c"]);
    c.network.heal();
    c.run(5_000);
    // The roster message of each side is turned away by the other, and so is everything else.
    expect(c.peer("a").members()).toEqual(["a"]);
    expect(c.peer("b").members()).toEqual(["b", "c"]);
    expect(c.peer("a").retiredDevices()).toEqual(["b", "c"]);
    expect(c.peer("b").retiredDevices()).toEqual(["a"]);
    c.peer("a").add("eggs");
    c.peer("b").add("tea");
    c.run(5_000);
    expect(texts(c, "a").sort()).toEqual(["eggs", "milk"]);
    expect(texts(c, "b").sort()).toEqual(["milk", "tea"]);
    expect(texts(c, "c").sort()).toEqual(["milk", "tea"]);
  });

  it("is safe: the side that stays alone forgets nothing it could not have forgotten, and the other side forgets among its own", () => {
    const c = split(2);
    const milk = c.peer("a").items()[0]?.id as string;
    c.retire("a", "b");
    c.retire("a", "c");
    c.retire("b", "a");
    c.peer("b").remove(milk);
    c.run(2_000);
    c.network.heal();
    c.run(5_000);
    // b and c count each other, and b's removal is held by both, so they forget it. a is no longer waited for
    // by them, and a does not ask them: it holds the milk, alive, and is turned away if it sends it.
    expect(c.clearOnRosters()).toBeGreaterThan(0);
    expect(c.peer("b").state.items.removed.size).toBe(0);
    expect(texts(c, "b")).toEqual([]);
    expect(texts(c, "c")).toEqual([]);
    expect(texts(c, "a")).toEqual(["milk"]);
  });
});
