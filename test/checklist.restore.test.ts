import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  listItems,
  removeItem,
  restoreItem,
  setDone,
  setText,
} from "../src/checklist";
import { HybridClock } from "../src/clock";

const newClock = () => new HybridClock("phone", () => 1_000);

describe("restoreItem", () => {
  it("brings a removed item back", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const back = restoreItem(removeItem(state, id), clock, id);
    expect(listItems(back)).toEqual([{ id, text: "buy milk", done: false }]);
  });

  it("brings it back with the latest text and done flag", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const edited = setDone(setText(state, clock, id, "buy oat milk"), clock, id, true);
    const back = restoreItem(removeItem(edited, id), clock, id);
    expect(listItems(back)).toEqual([{ id, text: "buy oat milk", done: true }]);
  });

  it("keeps the item's place in the list", () => {
    const clock = newClock();
    const milk = addItem(emptyChecklist(), clock, "milk");
    const eggs = addItem(milk.state, clock, "eggs");
    const back = restoreItem(removeItem(eggs.state, milk.id), clock, milk.id);
    expect(listItems(back).map((item) => item.text)).toEqual(["milk", "eggs"]);
  });

  it("can remove and restore the same item several times", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    let current = state;
    for (let i = 0; i < 3; i++) {
      current = removeItem(current, id);
      expect(listItems(current)).toEqual([]);
      current = restoreItem(current, clock, id);
      expect(listItems(current)).toHaveLength(1);
    }
  });

  it("is harmless on an item that is still present", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    expect(listItems(restoreItem(state, clock, id))).toEqual(listItems(state));
  });

  it("does not change the state it was given", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const removed = removeItem(state, id);
    restoreItem(removed, clock, id);
    expect(listItems(removed)).toEqual([]);
  });

  it("throws for an item this replica has never seen", () => {
    expect(() => restoreItem(emptyChecklist(), newClock(), "1:0:ghost")).toThrow(
      "unknown item: 1:0:ghost",
    );
  });
});
