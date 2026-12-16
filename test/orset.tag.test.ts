import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { tagOf } from "../src/orset";

describe("tagOf", () => {
  it("gives the same tag for the same stamp", () => {
    expect(tagOf({ wall: 5, counter: 1, node: "a" })).toBe(tagOf({ wall: 5, counter: 1, node: "a" }));
  });

  it("gives different tags when any field of the stamp differs", () => {
    const base = { wall: 5, counter: 1, node: "a" };
    expect(tagOf({ ...base, wall: 6 })).not.toBe(tagOf(base));
    expect(tagOf({ ...base, counter: 2 })).not.toBe(tagOf(base));
    expect(tagOf({ ...base, node: "b" })).not.toBe(tagOf(base));
  });

  it("cannot confuse (wall 1, counter 23) with (wall 12, counter 3)", () => {
    expect(tagOf({ wall: 1, counter: 23, node: "a" })).not.toBe(
      tagOf({ wall: 12, counter: 3, node: "a" }),
    );
  });

  it("is unique across many ticks of a frozen clock and across two nodes", () => {
    const a = new HybridClock("a", () => 1_000);
    const b = new HybridClock("b", () => 1_000);
    const tags = new Set<string>();
    for (let i = 0; i < 500; i++) {
      tags.add(tagOf(a.tick()));
      tags.add(tagOf(b.tick()));
    }
    expect(tags.size).toBe(1_000);
  });
});
