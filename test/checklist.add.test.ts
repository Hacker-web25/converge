import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { hasElement, parseTag } from "../src/orset";

const newClock = (node = "phone") => new HybridClock(node, () => 1_000);

describe("addItem", () => {
  it("creates the item with the given text and done = false", () => {
    const { state, id } = addItem(emptyChecklist(), newClock(), "buy milk");
    const fields = state.fields.get(id);
    expect(fields?.text.value).toBe("buy milk");
    expect(fields?.done.value).toBe(false);
  });

  it("puts the new id in the item set", () => {
    const { state, id } = addItem(emptyChecklist(), newClock(), "buy milk");
    expect(hasElement(state.items, id)).toBe(true);
  });

  it("makes an id that is a tag from the device's clock", () => {
    const { id } = addItem(emptyChecklist(), newClock("phone"), "buy milk");
    expect(parseTag(id)?.node).toBe("phone");
  });

  it("gives every item its own id, even with a frozen clock", () => {
    const clock = newClock();
    let state = emptyChecklist();
    const ids = new Set<string>();
    for (const text of ["milk", "eggs", "milk"]) {
      const added = addItem(state, clock, text);
      state = added.state;
      ids.add(added.id);
    }
    expect(ids.size).toBe(3);
    expect(state.fields.size).toBe(3);
  });

  it("gives items from two devices different ids", () => {
    const a = addItem(emptyChecklist(), newClock("a"), "milk");
    const b = addItem(emptyChecklist(), newClock("b"), "milk");
    expect(a.id).not.toBe(b.id);
  });

  it("does not change the state it was given", () => {
    const before = emptyChecklist();
    addItem(before, newClock(), "buy milk");
    expect(before.fields.size).toBe(0);
    expect(before.items.adds.size).toBe(0);
  });

  it("keeps items added earlier", () => {
    const clock = newClock();
    const first = addItem(emptyChecklist(), clock, "milk");
    const second = addItem(first.state, clock, "eggs");
    expect(second.state.fields.get(first.id)?.text.value).toBe("milk");
    expect(second.state.fields.get(second.id)?.text.value).toBe("eggs");
  });
});
