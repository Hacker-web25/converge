import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { addToSet, elements, emptyOrSet, hasElement, removeFromSet } from "../src/orset";

const newClock = () => new HybridClock("phone", () => 1_000);

describe("removeFromSet", () => {
  it("makes a present element disappear", () => {
    const added = addToSet(emptyOrSet(), newClock(), "milk");
    const removed = removeFromSet(added, "milk");
    expect(hasElement(removed, "milk")).toBe(false);
    expect(elements(removed)).toEqual([]);
  });

  it("removes every add of the element, not just the latest", () => {
    const clock = newClock();
    let state = emptyOrSet();
    state = addToSet(state, clock, "milk");
    state = addToSet(state, clock, "milk");
    state = removeFromSet(state, "milk");
    expect(hasElement(state, "milk")).toBe(false);
    expect(state.removed.size).toBe(2);
  });

  it("leaves other elements alone", () => {
    const clock = newClock();
    let state = emptyOrSet();
    state = addToSet(state, clock, "milk");
    state = addToSet(state, clock, "eggs");
    state = removeFromSet(state, "milk");
    expect(elements(state)).toEqual(["eggs"]);
  });

  it("does nothing for an element that is not there", () => {
    const added = addToSet(emptyOrSet(), newClock(), "milk");
    const after = removeFromSet(added, "bread");
    expect(after).toEqual(added);
  });

  it("keeps the add entries and records only tombstones", () => {
    const added = addToSet(emptyOrSet(), newClock(), "milk");
    const removed = removeFromSet(added, "milk");
    expect(removed.adds).toEqual(added.adds);
    expect(removed.removed.size).toBe(1);
  });

  it("does not change the state it was given", () => {
    const added = addToSet(emptyOrSet(), newClock(), "milk");
    removeFromSet(added, "milk");
    expect(hasElement(added, "milk")).toBe(true);
    expect(added.removed.size).toBe(0);
  });
});
