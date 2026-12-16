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
 * Why a checklist needs an OR-Set and not something simpler.
 *
 * Both "obvious" designs below are written out in full so the failure is
 * visible, not just claimed.
 */

// Design 1: a plain set of items. Merge = union of the two sets.
const naiveMerge = (a: Set<string>, b: Set<string>) => new Set([...a, ...b]);

// Design 2: a set plus a set of deleted item names. Merge = union of both,
// and an item is present only if it was never deleted.
interface TwoPhase {
  added: Set<string>;
  deleted: Set<string>;
}
const twoPhaseMerge = (a: TwoPhase, b: TwoPhase): TwoPhase => ({
  added: new Set([...a.added, ...b.added]),
  deleted: new Set([...a.deleted, ...b.deleted]),
});
const twoPhaseHas = (s: TwoPhase, item: string) => s.added.has(item) && !s.deleted.has(item);

describe("a deleted item must stay deleted, and a re-added one must come back", () => {
  it("design 1 (plain set, union merge) brings a deleted item back to life", () => {
    const phone = new Set(["milk"]);
    const laptop = new Set(["milk"]); // synced earlier
    laptop.delete("milk"); // the laptop deletes it

    // Next sync: the phone still has "milk", so the union puts it back.
    expect(naiveMerge(phone, laptop).has("milk")).toBe(true);
  });

  it("design 2 (deleted-names set) never lets you add the item again", () => {
    let list: TwoPhase = { added: new Set(["milk"]), deleted: new Set() };
    list = { ...list, deleted: new Set(["milk"]) }; // delete milk
    list = twoPhaseMerge(list, { added: new Set(["milk"]), deleted: new Set() }); // add milk again

    // "milk" is on the deleted list for good, so the re-add is ignored.
    expect(twoPhaseHas(list, "milk")).toBe(false);
  });

  it("the OR-Set keeps the deleted item deleted", () => {
    const phone = new HybridClock("phone", () => 1_000);
    const onPhone = addToSet(emptyOrSet(), phone, "milk");
    const onLaptop = removeFromSet(mergeOrSets(emptyOrSet(), onPhone), "milk");

    expect(hasElement(mergeOrSets(onPhone, onLaptop), "milk")).toBe(false);
    expect(hasElement(mergeOrSets(onLaptop, onPhone), "milk")).toBe(false);
  });

  it("the OR-Set also lets you add the item again after deleting it", () => {
    const phone = new HybridClock("phone", () => 1_000);
    let list = addToSet(emptyOrSet(), phone, "milk");
    list = removeFromSet(list, "milk");
    list = addToSet(list, phone, "milk");

    const other = mergeOrSets(emptyOrSet(), list);
    expect(elements(list)).toEqual(["milk"]);
    expect(elements(other)).toEqual(["milk"]);
  });
});
