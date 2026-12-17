import { describe, expect, it } from "vitest";
import {
  addItem,
  compareItemIds,
  emptyChecklist,
  listItems,
  type ChecklistState,
} from "../src/checklist";
import { HybridClock } from "../src/clock";
import { addToSet, parseTag, tagOf } from "../src/orset";

describe("compareItemIds", () => {
  it("orders by wall time first", () => {
    const early = tagOf({ wall: 1, counter: 9, node: "z" });
    const late = tagOf({ wall: 2, counter: 0, node: "a" });
    expect(compareItemIds(early, late)).toBeLessThan(0);
    expect(compareItemIds(late, early)).toBeGreaterThan(0);
  });

  it("compares numbers as numbers, not as text", () => {
    const nine = tagOf({ wall: 9, counter: 0, node: "a" });
    const ten = tagOf({ wall: 10, counter: 0, node: "a" });
    expect(compareItemIds(nine, ten)).toBeLessThan(0);
  });

  it("falls back to counter, then node", () => {
    const a = tagOf({ wall: 5, counter: 1, node: "b" });
    const b = tagOf({ wall: 5, counter: 2, node: "a" });
    const c = tagOf({ wall: 5, counter: 2, node: "c" });
    expect(compareItemIds(a, b)).toBeLessThan(0);
    expect(compareItemIds(b, c)).toBeLessThan(0);
  });

  it("is 0 for the same id", () => {
    const id = tagOf({ wall: 5, counter: 1, node: "a" });
    expect(compareItemIds(id, id)).toBe(0);
  });

  it("puts real tags before strings that are not tags", () => {
    const tag = tagOf({ wall: 5, counter: 1, node: "a" });
    expect(compareItemIds(tag, "not-a-tag")).toBeLessThan(0);
    expect(compareItemIds("not-a-tag", tag)).toBeGreaterThan(0);
  });

  it("orders strings that are not tags by plain string order", () => {
    expect(compareItemIds("apple", "banana")).toBeLessThan(0);
    expect(compareItemIds("banana", "apple")).toBeGreaterThan(0);
  });
});

describe("listItems order", () => {
  it("lists items in the order they were created", () => {
    const clock = new HybridClock("phone", () => 1_000);
    let state = emptyChecklist();
    for (const text of ["first", "second", "third", "fourth"]) {
      state = addItem(state, clock, text).state;
    }
    expect(listItems(state).map((item) => item.text)).toEqual(["first", "second", "third", "fourth"]);
  });

  it("keeps creation order when the wall clock does not move", () => {
    const clock = new HybridClock("phone", () => 7);
    let state = emptyChecklist();
    for (let i = 0; i < 12; i++) state = addItem(state, clock, `item ${i}`).state;
    expect(listItems(state).map((item) => item.text)).toEqual(
      Array.from({ length: 12 }, (_, i) => `item ${i}`),
    );
  });

  it("puts an item made after seeing another one after it, even if its clock is behind", () => {
    // The laptop's clock is far ahead of the phone's.
    const laptop = new HybridClock("laptop", () => 50_000);
    const phone = new HybridClock("phone", () => 1_000);

    const fromLaptop = addItem(emptyChecklist(), laptop, "made on the laptop");

    // The phone sees the laptop's item, then adds its own.
    const seen = parseTag(fromLaptop.id);
    if (!seen) throw new Error("item id should be a tag");
    phone.receive(seen);
    const fromPhone = addItem(fromLaptop.state, phone, "made on the phone later");

    expect(listItems(fromPhone.state).map((item) => item.text)).toEqual([
      "made on the laptop",
      "made on the phone later",
    ]);
  });

  it("does not depend on the order ids were inserted", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const first = addItem(emptyChecklist(), clock, "first");
    const second = addItem(first.state, clock, "second");

    // Rebuild the same two items, inserting the newer one first.
    const reversedFields = new Map([
      [second.id, second.state.fields.get(second.id)!],
      [first.id, first.state.fields.get(first.id)!],
    ]);
    const reordered: ChecklistState = { items: second.state.items, fields: reversedFields };

    expect(listItems(reordered).map((item) => item.text)).toEqual(["first", "second"]);
  });

  it("lists an id that is not a tag after all real items", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const real = addItem(emptyChecklist(), clock, "real");
    const odd = "000-odd";
    const fields = new Map(real.state.fields);
    const oddFields = real.state.fields.get(real.id);
    if (!oddFields) throw new Error("expected registers for the real item");
    fields.set(odd, oddFields);
    const state: ChecklistState = { items: addToSet(real.state.items, clock, odd), fields };

    expect(listItems(state).map((item) => item.id)).toEqual([real.id, odd]);
  });
});
