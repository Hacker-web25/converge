import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { removeFromSet } from "../src/orset";

const newClock = () => new HybridClock("phone", () => 1_000);

describe("listItems", () => {
  it("is empty for an empty checklist", () => {
    expect(listItems(emptyChecklist())).toEqual([]);
  });

  it("shows each item's id, text and done flag", () => {
    const { state, id } = addItem(emptyChecklist(), newClock(), "buy milk");
    expect(listItems(state)).toEqual([{ id, text: "buy milk", done: false }]);
  });

  it("shows every present item", () => {
    const clock = newClock();
    let state = emptyChecklist();
    for (const text of ["milk", "eggs", "bread"]) state = addItem(state, clock, text).state;
    expect(listItems(state).map((item) => item.text).sort()).toEqual(["bread", "eggs", "milk"]);
  });

  it("leaves out an item that has been removed from the item set", () => {
    const clock = newClock();
    const milk = addItem(emptyChecklist(), clock, "milk");
    const eggs = addItem(milk.state, clock, "eggs");
    const withoutMilk: ChecklistState = {
      ...eggs.state,
      items: removeFromSet(eggs.state.items, milk.id),
    };
    expect(listItems(withoutMilk).map((item) => item.text)).toEqual(["eggs"]);
  });

  it("skips an id that is in the item set but has no registers", () => {
    const { state } = addItem(emptyChecklist(), newClock(), "milk");
    const broken: ChecklistState = { items: state.items, fields: new Map() };
    expect(listItems(broken)).toEqual([]);
  });
});
