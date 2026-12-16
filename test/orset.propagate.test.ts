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

describe("a removal travels with the next sync", () => {
  it("phone adds, laptop receives and removes, phone receives the removal", () => {
    // The phone's clock is ten minutes behind. The OR-Set does not care: it
    // only needs tags to be unique, not clocks to be right.
    const phone = new HybridClock("phone", () => 1_000_000 - 600_000);

    let onPhone = addToSet(emptyOrSet(), phone, "milk");
    let onLaptop = mergeOrSets(emptyOrSet(), onPhone); // sync phone -> laptop
    expect(hasElement(onLaptop, "milk")).toBe(true);

    onLaptop = removeFromSet(onLaptop, "milk");
    expect(hasElement(onLaptop, "milk")).toBe(false);
    expect(hasElement(onPhone, "milk")).toBe(true); // phone has not synced yet

    onPhone = mergeOrSets(onPhone, onLaptop); // sync laptop -> phone
    expect(hasElement(onPhone, "milk")).toBe(false);
    expect(elements(onPhone)).toEqual(elements(onLaptop));
  });

  it("the same removal arriving twice, or arriving first, changes nothing", () => {
    const phone = new HybridClock("phone", () => 1_000);
    const added = addToSet(emptyOrSet(), phone, "milk");
    const removed = removeFromSet(added, "milk");

    const once = mergeOrSets(added, removed);
    const twice = mergeOrSets(once, removed);
    const reordered = mergeOrSets(removed, added);

    expect(hasElement(once, "milk")).toBe(false);
    expect(twice).toEqual(once);
    expect(reordered).toEqual(once);
  });
});
