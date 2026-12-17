import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  listItems,
  mergeChecklists,
  setDone,
  setText,
} from "../src/index";

/** Two devices that start from the same checklist and then work offline. */
function twoDevicesWithOneItem() {
  const base = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "buy milk");
  const phone = new HybridClock("phone", () => 2_000);
  const laptop = new HybridClock("laptop", () => 2_000);
  return { base: base.state, id: base.id, phone, laptop };
}

describe("edits to different fields of one item", () => {
  it("both survive: new text on one device, a tick on the other", () => {
    const { base, id, phone, laptop } = twoDevicesWithOneItem();
    const onPhone = setText(base, phone, id, "buy oat milk");
    const onLaptop = setDone(base, laptop, id, true);

    const expected = [{ id, text: "buy oat milk", done: true }];
    expect(listItems(mergeChecklists(onPhone, onLaptop))).toEqual(expected);
    expect(listItems(mergeChecklists(onLaptop, onPhone))).toEqual(expected);
  });

  it("both survive even when the tick has the older timestamp", () => {
    const { base, id } = twoDevicesWithOneItem();
    const earlyTick = setDone(base, new HybridClock("laptop", () => 2_000), id, true);
    const lateEdit = setText(base, new HybridClock("phone", () => 9_000), id, "buy oat milk");

    const merged = listItems(mergeChecklists(earlyTick, lateEdit));
    expect(merged).toEqual([{ id, text: "buy oat milk", done: true }]);
  });

  it("both survive when several fields change on each side", () => {
    const { base, id, phone, laptop } = twoDevicesWithOneItem();
    // The phone edits the text twice; the laptop ticks, unticks, then ticks.
    let onPhone = setText(base, phone, id, "oat milk");
    onPhone = setText(onPhone, phone, id, "oat milk, 2 litres");
    let onLaptop = setDone(base, laptop, id, true);
    onLaptop = setDone(onLaptop, laptop, id, false);
    onLaptop = setDone(onLaptop, laptop, id, true);

    expect(listItems(mergeChecklists(onPhone, onLaptop))).toEqual([
      { id, text: "oat milk, 2 litres", done: true },
    ]);
  });

  it("different items edited on different devices are all kept", () => {
    const clockA = new HybridClock("a", () => 1_000);
    const first = addItem(emptyChecklist(), clockA, "milk");
    const second = addItem(first.state, clockA, "eggs");

    const onA = setText(second.state, new HybridClock("a", () => 2_000), first.id, "oat milk");
    const onB = setDone(second.state, new HybridClock("b", () => 2_000), second.id, true);

    expect(listItems(mergeChecklists(onA, onB))).toEqual([
      { id: first.id, text: "oat milk", done: false },
      { id: second.id, text: "eggs", done: true },
    ]);
  });
});
