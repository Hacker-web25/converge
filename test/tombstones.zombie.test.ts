import { describe, expect, it } from "vitest";
import {
  addItem,
  digestOf,
  emptyChecklist,
  HybridClock,
  listItems,
  mergeChecklists,
  removeItem,
  syncChecklist,
  type ChecklistState,
} from "../src/index";
import { clearTombstones } from "../src/tombstones";

/**
 * Why a removal may only be cleared once the devices that could still hold the add have it too.
 *
 * The phone adds milk and the laptop gets it. The laptop removes it. Then the laptop forgets the
 * removal, as a device that clears its tombstones would. Whether milk comes back depends on one thing
 * only: whether the phone had the removal by then.
 */
function milkOnBothThenRemovedOnTheLaptop() {
  const phone = new HybridClock("phone", () => 1_000);
  const laptop = new HybridClock("laptop", () => 1_000);
  const added = addItem(emptyChecklist(), phone, "milk");
  const onPhone = added.state;
  const onLaptop = removeItem(syncChecklist(emptyChecklist(), onPhone, laptop), added.id);
  const tag = [...onLaptop.items.removed][0] as string;
  return { phone, laptop, onPhone, onLaptop, tag, id: added.id };
}

describe("clearing a removal", () => {
  it("brings the item back from a device that never heard of the removal, on every device it reaches", () => {
    const { phone, laptop, onPhone, onLaptop, tag } = milkOnBothThenRemovedOnTheLaptop();

    const forgotten = clearTombstones(onLaptop, [tag]);
    expect(listItems(forgotten)).toEqual([]);

    // The phone still holds the add and never heard of the removal. Its next greeting undoes it.
    const laptopAfter = syncChecklist(forgotten, onPhone, laptop);
    expect(listItems(laptopAfter).map((item) => item.text)).toEqual(["milk"]);

    // And it spreads: a third device that gets the list from the laptop has milk too, for good,
    // since nothing records that anyone ever removed it.
    const third = new HybridClock("third", () => 1_000);
    const thirdState = syncChecklist(emptyChecklist(), laptopAfter, third);
    expect(listItems(thirdState).map((item) => item.text)).toEqual(["milk"]);
    expect(listItems(syncChecklist(onPhone, laptopAfter, phone)).map((item) => item.text)).toEqual(["milk"]);
  });

  it("is harmless once the phone has the removal, whoever merges with whom afterwards", () => {
    const { phone, laptop, onPhone, onLaptop, tag } = milkOnBothThenRemovedOnTheLaptop();

    // The phone hears of the removal, then the laptop forgets it.
    const phoneAfter = syncChecklist(onPhone, onLaptop, phone);
    const forgotten = clearTombstones(onLaptop, [tag]);

    // The phone still sends its add and its removal together, so the laptop gets the pair back.
    // It is removed on arrival, and milk stays off the list on both.
    const laptopAfter = syncChecklist(forgotten, phoneAfter, laptop);
    expect(listItems(laptopAfter)).toEqual([]);
    expect(listItems(phoneAfter)).toEqual([]);
    expect(digestOf(laptopAfter)).toBe(digestOf(phoneAfter));
  });

  it("is harmless once the phone has forgotten the removal too", () => {
    const { phone, onPhone, onLaptop, tag } = milkOnBothThenRemovedOnTheLaptop();
    const phoneAfter = syncChecklist(onPhone, onLaptop, phone);
    const bothForgot: ChecklistState[] = [clearTombstones(onLaptop, [tag]), clearTombstones(phoneAfter, [tag])];

    const merged = mergeChecklists(bothForgot[0] as ChecklistState, bothForgot[1] as ChecklistState);
    expect(listItems(merged)).toEqual([]);
    expect(merged.items.adds.size).toBe(0);
    expect(merged.items.removed.size).toBe(0);
  });
});
