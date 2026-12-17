import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems, removeItem, setText } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { hasElement } from "../src/orset";

const newClock = () => new HybridClock("phone", () => 1_000);

describe("removeItem", () => {
  it("takes the item out of the list", () => {
    const { state, id } = addItem(emptyChecklist(), newClock(), "buy milk");
    expect(listItems(removeItem(state, id))).toEqual([]);
    expect(hasElement(removeItem(state, id).items, id)).toBe(false);
  });

  it("leaves other items in the list", () => {
    const clock = newClock();
    const milk = addItem(emptyChecklist(), clock, "milk");
    const eggs = addItem(milk.state, clock, "eggs");
    expect(listItems(removeItem(eggs.state, milk.id)).map((item) => item.text)).toEqual(["eggs"]);
  });

  it("keeps the item's registers so it can be restored later", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const edited = setText(state, clock, id, "buy oat milk");
    const removed = removeItem(edited, id);
    expect(removed.fields.get(id)?.text.value).toBe("buy oat milk");
  });

  it("does nothing for an id that is not in the list", () => {
    const { state } = addItem(emptyChecklist(), newClock(), "buy milk");
    const same = removeItem(state, "1:0:ghost");
    expect(listItems(same)).toEqual(listItems(state));
  });

  it("does nothing when the item was already removed", () => {
    const { state, id } = addItem(emptyChecklist(), newClock(), "buy milk");
    const once = removeItem(state, id);
    const twice = removeItem(once, id);
    expect(listItems(twice)).toEqual([]);
    expect(twice.items).toEqual(once.items);
  });

  it("does not change the state it was given", () => {
    const { state, id } = addItem(emptyChecklist(), newClock(), "buy milk");
    removeItem(state, id);
    expect(listItems(state)).toHaveLength(1);
  });
});
