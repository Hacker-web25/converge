import { describe, expect, it } from "vitest";
import {
  addItem,
  digestOf,
  emptyChecklist,
  listItems,
  mergeChecklists,
  removeItem,
  restoreItem,
  setDone,
  setText,
  encodeChecklist,
  type ChecklistState,
} from "../src/index";
import { clearTombstones, dropTags } from "../src/tombstones";
import { fixedClock } from "./helpers/lists";

/** A checklist with "milk" (ticked, with a new text) and "eggs", and milk removed. Returns the tag of milk's only add. */
function withMilkRemoved() {
  const clock = fixedClock("phone");
  const milk = addItem(emptyChecklist(), clock, "milk");
  const eggs = addItem(milk.state, clock, "eggs");
  const edited = setDone(setText(eggs.state, clock, milk.id, "oat milk"), clock, milk.id, true);
  const state = removeItem(edited, milk.id);
  const tag = [...state.items.removed][0] as string;
  return { clock, state, milk: milk.id, eggs: eggs.id, tag };
}

describe("clearTombstones", () => {
  it("drops a removed add and the removal that covers it", () => {
    const { state, tag } = withMilkRemoved();
    const cleared = clearTombstones(state, [tag]);
    expect(cleared.items.adds.has(tag)).toBe(false);
    expect(cleared.items.removed.has(tag)).toBe(false);
    expect(cleared.items.removed.size).toBe(0);
    expect(cleared.items.adds.size).toBe(1);
  });

  it("leaves what a person sees as it was", () => {
    const { state, tag, eggs } = withMilkRemoved();
    const cleared = clearTombstones(state, [tag]);
    expect(listItems(cleared)).toEqual(listItems(state));
    expect(listItems(cleared).map((item) => item.id)).toEqual([eggs]);
  });

  it("keeps the registers of a removed item, so it can still be restored with its text and tick", () => {
    const { state, tag, milk, clock } = withMilkRemoved();
    const cleared = clearTombstones(state, [tag]);
    expect(cleared.fields.get(milk)?.text.value).toBe("oat milk");
    const back = restoreItem(cleared, clock, milk);
    expect(listItems(back).find((item) => item.id === milk)).toEqual({ id: milk, text: "oat milk", done: true });
  });

  it("drops only the tags it is given, and an item that was removed and restored keeps the add it has now", () => {
    const clock = fixedClock("phone");
    const { state: added, id } = addItem(emptyChecklist(), clock, "milk");
    const removed = removeItem(added, id);
    const first = [...removed.items.removed][0] as string;
    const restored = restoreItem(removed, clock, id);
    const second = [...restored.items.adds.keys()].find((tag) => tag !== first) as string;

    const cleared = clearTombstones(restored, [first]);
    expect([...cleared.items.adds.keys()]).toEqual([second]);
    expect(cleared.items.removed.size).toBe(0);
    expect(listItems(cleared)).toEqual([{ id, text: "milk", done: false }]);
  });

  it("does nothing to a tag that is still live, and gives back the same checklist", () => {
    const { state, eggs } = withMilkRemoved();
    const live = [...state.items.adds].find(([, id]) => id === eggs)?.[0] as string;
    expect(clearTombstones(state, [live])).toBe(state);
  });

  it("does nothing to a tag it has never heard of, and gives back the same checklist", () => {
    const { state } = withMilkRemoved();
    expect(clearTombstones(state, ["1:0:nobody"])).toBe(state);
    expect(clearTombstones(state, [])).toBe(state);
  });

  it("does not change the checklist it is given", () => {
    const { state, tag } = withMilkRemoved();
    const before = encodeChecklist(state);
    clearTombstones(state, [tag]);
    expect(encodeChecklist(state)).toBe(before);
    expect(state.items.removed.has(tag)).toBe(true);
  });

  it("gives the same answer when done again", () => {
    const { state, tag } = withMilkRemoved();
    const once = clearTombstones(state, [tag]);
    expect(clearTombstones(once, [tag])).toBe(once);
  });

  it("leaves a checklist that the reader accepts and that is smaller", () => {
    const { state, tag } = withMilkRemoved();
    const cleared = clearTombstones(state, [tag]);
    expect(encodeChecklist(cleared).length).toBeLessThan(encodeChecklist(state).length);
    expect(digestOf(cleared)).not.toBe(digestOf(state));
  });

  it("is undone by a merge with a checklist that still holds the removal, which does no harm", () => {
    const { state, tag } = withMilkRemoved();
    const cleared = clearTombstones(state, [tag]);
    const merged: ChecklistState = mergeChecklists(cleared, state);
    expect(digestOf(merged)).toBe(digestOf(state));
    expect(merged.items.removed.has(tag)).toBe(true);
    expect(listItems(merged)).toEqual(listItems(state));
  });
});

describe("dropTags", () => {
  it("also drops an add that is still live, which takes the item off the list", () => {
    const { state, eggs, tag } = withMilkRemoved();
    const live = [...state.items.adds].find(([, id]) => id === eggs)?.[0] as string;
    const dropped = dropTags(state, new Set([live, tag]));
    expect(listItems(dropped)).toEqual([]);
    expect(dropped.items.adds.size).toBe(0);
    expect(dropped.fields.has(eggs)).toBe(true);
  });

  it("gives back the same checklist when none of the tags is there", () => {
    const { state } = withMilkRemoved();
    expect(dropTags(state, new Set(["1:0:nobody"]))).toBe(state);
  });
});
