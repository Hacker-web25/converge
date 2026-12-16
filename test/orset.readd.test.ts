import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { addToSet, elements, emptyOrSet, hasElement, removeFromSet } from "../src/orset";

describe("adding an element again after removing it", () => {
  it("brings it back, because the new add has a tag the removal never covered", () => {
    const clock = new HybridClock("phone", () => 1_000);
    let state = emptyOrSet();
    state = addToSet(state, clock, "milk");
    state = removeFromSet(state, "milk");
    expect(hasElement(state, "milk")).toBe(false);

    state = addToSet(state, clock, "milk");
    expect(hasElement(state, "milk")).toBe(true);
  });

  it("keeps the old tombstone, so the first add stays removed", () => {
    const clock = new HybridClock("phone", () => 1_000);
    let state = emptyOrSet();
    state = addToSet(state, clock, "milk");
    const [firstTag] = [...state.adds.keys()];
    state = removeFromSet(state, "milk");
    state = addToSet(state, clock, "milk");

    expect(firstTag).toBeDefined();
    expect(state.removed.has(firstTag as string)).toBe(true);
    expect(state.adds.size).toBe(2);
    expect(state.removed.size).toBe(1);
  });

  it("can repeat any number of times", () => {
    const clock = new HybridClock("phone", () => 1_000);
    let state = emptyOrSet();
    for (let round = 0; round < 5; round++) {
      state = addToSet(state, clock, "milk");
      expect(elements(state)).toEqual(["milk"]);
      state = removeFromSet(state, "milk");
      expect(elements(state)).toEqual([]);
    }
  });
});
