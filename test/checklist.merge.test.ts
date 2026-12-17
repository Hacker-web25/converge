import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  listItems,
  mergeChecklists,
  removeItem,
  setText,
} from "../src/index";

const newClock = (node: string, wall = 1_000) => new HybridClock(node, () => wall);

describe("mergeChecklists", () => {
  it("merging with an empty checklist changes nothing", () => {
    const { state } = addItem(emptyChecklist(), newClock("a"), "milk");
    expect(listItems(mergeChecklists(state, emptyChecklist()))).toEqual(listItems(state));
    expect(listItems(mergeChecklists(emptyChecklist(), state))).toEqual(listItems(state));
  });

  it("two empty checklists merge to an empty one", () => {
    expect(listItems(mergeChecklists(emptyChecklist(), emptyChecklist()))).toEqual([]);
  });

  it("keeps items that were added on different devices", () => {
    const phone = addItem(emptyChecklist(), newClock("phone"), "milk");
    const laptop = addItem(emptyChecklist(), newClock("laptop"), "eggs");
    const merged = mergeChecklists(phone.state, laptop.state);
    expect(listItems(merged).map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
  });

  it("takes the later edit when both devices changed the same text", () => {
    const base = addItem(emptyChecklist(), newClock("phone"), "milk");
    const early = setText(base.state, newClock("phone", 2_000), base.id, "oat milk");
    const late = setText(base.state, newClock("laptop", 3_000), base.id, "soy milk");
    expect(listItems(mergeChecklists(early, late))[0]?.text).toBe("soy milk");
    expect(listItems(mergeChecklists(late, early))[0]?.text).toBe("soy milk");
  });

  it("an item removed on one device is gone after the merge", () => {
    const base = addItem(emptyChecklist(), newClock("phone"), "milk");
    const removed = removeItem(base.state, base.id);
    expect(listItems(mergeChecklists(base.state, removed))).toEqual([]);
    expect(listItems(mergeChecklists(removed, base.state))).toEqual([]);
  });

  it("keeps the registers of an item only one side has seen", () => {
    const { state, id } = addItem(emptyChecklist(), newClock("a"), "milk");
    const merged = mergeChecklists(emptyChecklist(), state);
    expect(merged.fields.get(id)?.text.value).toBe("milk");
  });

  it("does not change either input", () => {
    const left = addItem(emptyChecklist(), newClock("a"), "milk").state;
    const right = addItem(emptyChecklist(), newClock("b"), "eggs").state;
    mergeChecklists(left, right);
    expect(listItems(left)).toHaveLength(1);
    expect(listItems(right)).toHaveLength(1);
    expect(left.fields.size).toBe(1);
    expect(right.fields.size).toBe(1);
  });
});
