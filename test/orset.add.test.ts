import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { addToSet, emptyOrSet, tagOf } from "../src/orset";

describe("addToSet", () => {
  it("records the element under a tag taken from the clock", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const state = addToSet(emptyOrSet(), clock, "milk");
    expect([...state.adds]).toEqual([[tagOf({ wall: 1_000, counter: 0, node: "phone" }), "milk"]]);
    expect(state.removed.size).toBe(0);
  });

  it("gives every add its own tag, even for the same element", () => {
    const clock = new HybridClock("phone", () => 1_000);
    let state = emptyOrSet();
    state = addToSet(state, clock, "milk");
    state = addToSet(state, clock, "milk");
    state = addToSet(state, clock, "milk");
    expect(state.adds.size).toBe(3);
    expect(new Set(state.adds.values())).toEqual(new Set(["milk"]));
  });

  it("does not change the state it was given", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const before = emptyOrSet();
    const after = addToSet(before, clock, "milk");
    expect(before.adds.size).toBe(0);
    expect(after.adds.size).toBe(1);
    expect(after).not.toBe(before);
  });

  it("keeps adds from earlier states", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const one = addToSet(emptyOrSet(), clock, "milk");
    const two = addToSet(one, clock, "eggs");
    expect([...two.adds.values()].sort()).toEqual(["eggs", "milk"]);
  });
});
