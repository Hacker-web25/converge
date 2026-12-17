import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems, setText } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { compareHlc } from "../src/hlc";

const newClock = (node = "phone") => new HybridClock(node, () => 1_000);

describe("setText", () => {
  it("changes the item's text", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const edited = setText(state, clock, id, "buy oat milk");
    expect(listItems(edited)).toEqual([{ id, text: "buy oat milk", done: false }]);
  });

  it("writes the text register with a newer stamp", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const edited = setText(state, clock, id, "buy oat milk");
    const before = state.fields.get(id)?.text.stamp;
    const after = edited.fields.get(id)?.text.stamp;
    if (!before || !after) throw new Error("expected a text register");
    expect(compareHlc(after, before)).toBeGreaterThan(0);
  });

  it("leaves the done register exactly as it was", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const edited = setText(state, clock, id, "buy oat milk");
    expect(edited.fields.get(id)?.done).toBe(state.fields.get(id)?.done);
  });

  it("leaves other items alone", () => {
    const clock = newClock();
    const milk = addItem(emptyChecklist(), clock, "milk");
    const eggs = addItem(milk.state, clock, "eggs");
    const edited = setText(eggs.state, clock, eggs.id, "a dozen eggs");
    expect(edited.fields.get(milk.id)).toBe(eggs.state.fields.get(milk.id));
  });

  it("does not change the state it was given", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    setText(state, clock, id, "buy oat milk");
    expect(state.fields.get(id)?.text.value).toBe("buy milk");
  });

  it("keeps the item set unchanged", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    expect(setText(state, clock, id, "x").items).toBe(state.items);
  });

  it("applies several edits in a row, last one wins", () => {
    const clock = newClock();
    const added = addItem(emptyChecklist(), clock, "a");
    let state = added.state;
    for (const text of ["b", "c", "d"]) state = setText(state, clock, added.id, text);
    expect(state.fields.get(added.id)?.text.value).toBe("d");
  });

  it("throws for an item this replica has never seen", () => {
    expect(() => setText(emptyChecklist(), newClock(), "1:0:ghost", "x")).toThrow(
      "unknown item: 1:0:ghost",
    );
  });
});
