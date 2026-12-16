import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import {
  addToSet,
  elements,
  emptyOrSet,
  hasElement,
  mergeOrSets,
  removeFromSet,
} from "../src/index";

const clockFor = (node: string) => new HybridClock(node, () => 1_000);

describe("mergeOrSets", () => {
  it("combines elements added independently on two replicas", () => {
    const a = addToSet(emptyOrSet(), clockFor("a"), "milk");
    const b = addToSet(emptyOrSet(), clockFor("b"), "eggs");
    expect(elements(mergeOrSets(a, b))).toEqual(["eggs", "milk"]);
  });

  it("carries removals across", () => {
    const base = addToSet(emptyOrSet(), clockFor("a"), "milk");
    const removedOnA = removeFromSet(base, "milk");
    const merged = mergeOrSets(base, removedOnA);
    expect(hasElement(merged, "milk")).toBe(false);
  });

  it("keeps an add the other side has not seen when only one side removed", () => {
    const base = addToSet(emptyOrSet(), clockFor("a"), "milk");
    const removedOnA = removeFromSet(base, "milk");
    const addedOnB = addToSet(base, clockFor("b"), "milk"); // a second add of "milk"
    const merged = mergeOrSets(removedOnA, addedOnB);
    expect(hasElement(merged, "milk")).toBe(true);
  });

  it("does not change either input", () => {
    const a = addToSet(emptyOrSet(), clockFor("a"), "milk");
    const b = addToSet(emptyOrSet(), clockFor("b"), "eggs");
    mergeOrSets(a, b);
    expect(elements(a)).toEqual(["milk"]);
    expect(elements(b)).toEqual(["eggs"]);
  });

  it("merging a state with itself changes nothing", () => {
    const a = removeFromSet(addToSet(emptyOrSet(), clockFor("a"), "milk"), "milk");
    expect(mergeOrSets(a, a)).toEqual(a);
  });
});
