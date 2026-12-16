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

/**
 * Both devices start with "milk" on the list. Then, with no sync in between:
 *   - the laptop removes "milk"
 *   - the phone adds "milk" again (it did not know the laptop was removing it)
 */
function concurrentRemoveAndAdd() {
  const phone = new HybridClock("phone", () => 1_000);

  const shared = addToSet(emptyOrSet(), phone, "milk");
  const onLaptop = removeFromSet(shared, "milk");
  const onPhone = addToSet(shared, phone, "milk");
  return { onPhone, onLaptop };
}

describe("add wins over a concurrent remove", () => {
  it("keeps the element when the phone merges the laptop's state", () => {
    const { onPhone, onLaptop } = concurrentRemoveAndAdd();
    expect(hasElement(mergeOrSets(onPhone, onLaptop), "milk")).toBe(true);
  });

  it("keeps the element when the laptop merges the phone's state", () => {
    const { onPhone, onLaptop } = concurrentRemoveAndAdd();
    expect(hasElement(mergeOrSets(onLaptop, onPhone), "milk")).toBe(true);
  });

  it("ends with both devices in exactly the same state", () => {
    const { onPhone, onLaptop } = concurrentRemoveAndAdd();
    expect(mergeOrSets(onPhone, onLaptop)).toEqual(mergeOrSets(onLaptop, onPhone));
  });

  it("only the add the remover could not see survives", () => {
    const { onPhone, onLaptop } = concurrentRemoveAndAdd();
    const merged = mergeOrSets(onPhone, onLaptop);
    expect(merged.adds.size).toBe(2); // the original add and the new one
    expect(merged.removed.size).toBe(1); // only the original was covered by the removal
    expect(elements(merged)).toEqual(["milk"]);
  });

  it("a remove that has seen every add does remove the element", () => {
    const phone = new HybridClock("phone", () => 1_000);
    const shared = addToSet(emptyOrSet(), phone, "milk");
    const onPhone = addToSet(shared, phone, "milk");
    const removedAfterSeeingBoth = removeFromSet(mergeOrSets(shared, onPhone), "milk");
    expect(hasElement(removedAfterSeeingBoth, "milk")).toBe(false);
  });
});
