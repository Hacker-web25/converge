import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, listItems, setDone, setText } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { compareHlc } from "../src/hlc";

const newClock = (node = "phone") => new HybridClock(node, () => 1_000);

describe("setDone", () => {
  it("ticks an item", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    expect(listItems(setDone(state, clock, id, true))).toEqual([
      { id, text: "buy milk", done: true },
    ]);
  });

  it("unticks an item again", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const ticked = setDone(state, clock, id, true);
    const unticked = setDone(ticked, clock, id, false);
    expect(listItems(unticked)[0]?.done).toBe(false);
  });

  it("writes the done register with a newer stamp", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const ticked = setDone(state, clock, id, true);
    const before = state.fields.get(id)?.done.stamp;
    const after = ticked.fields.get(id)?.done.stamp;
    if (!before || !after) throw new Error("expected a done register");
    expect(compareHlc(after, before)).toBeGreaterThan(0);
  });

  it("leaves the text register exactly as it was", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const ticked = setDone(state, clock, id, true);
    expect(ticked.fields.get(id)?.text).toBe(state.fields.get(id)?.text);
  });

  it("leaves other items alone", () => {
    const clock = newClock();
    const milk = addItem(emptyChecklist(), clock, "milk");
    const eggs = addItem(milk.state, clock, "eggs");
    const ticked = setDone(eggs.state, clock, eggs.id, true);
    expect(ticked.fields.get(milk.id)).toBe(eggs.state.fields.get(milk.id));
  });

  it("does not change the state it was given", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    setDone(state, clock, id, true);
    expect(state.fields.get(id)?.done.value).toBe(false);
  });

  it("works together with setText on the same item", () => {
    const clock = newClock();
    const { state, id } = addItem(emptyChecklist(), clock, "buy milk");
    const edited = setDone(setText(state, clock, id, "buy oat milk"), clock, id, true);
    expect(listItems(edited)).toEqual([{ id, text: "buy oat milk", done: true }]);
  });

  it("throws for an item this replica has never seen", () => {
    expect(() => setDone(emptyChecklist(), newClock(), "1:0:ghost", true)).toThrow(
      "unknown item: 1:0:ghost",
    );
  });
});
