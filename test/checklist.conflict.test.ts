import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  HybridClock,
  listItems,
  mergeChecklists,
  setDone,
  setText,
  type ChecklistState,
} from "../src/index";

function sharedItem() {
  const base = addItem(emptyChecklist(), new HybridClock("phone", () => 1_000), "buy milk");
  return { base: base.state, id: base.id };
}

/** Merge three replicas in each of the six possible orders. */
function everyMergeOrder(a: ChecklistState, b: ChecklistState, c: ChecklistState) {
  return [
    mergeChecklists(mergeChecklists(a, b), c),
    mergeChecklists(mergeChecklists(a, c), b),
    mergeChecklists(mergeChecklists(b, a), c),
    mergeChecklists(mergeChecklists(b, c), a),
    mergeChecklists(mergeChecklists(c, a), b),
    mergeChecklists(mergeChecklists(c, b), a),
  ];
}

describe("concurrent edits to the same field", () => {
  it("the later edit wins on both sides of the merge", () => {
    const { base, id } = sharedItem();
    const early = setText(base, new HybridClock("phone", () => 2_000), id, "oat milk");
    const late = setText(base, new HybridClock("laptop", () => 3_000), id, "soy milk");
    expect(listItems(mergeChecklists(early, late))[0]?.text).toBe("soy milk");
    expect(listItems(mergeChecklists(late, early))[0]?.text).toBe("soy milk");
  });

  it("an exact tie in time is broken the same way on both sides", () => {
    const { base, id } = sharedItem();
    const fromPhone = setText(base, new HybridClock("phone", () => 2_000), id, "oat milk");
    const fromLaptop = setText(base, new HybridClock("laptop", () => 2_000), id, "soy milk");
    const one = listItems(mergeChecklists(fromPhone, fromLaptop));
    const other = listItems(mergeChecklists(fromLaptop, fromPhone));
    expect(one).toEqual(other);
    // The larger node id wins a full tie, and "phone" > "laptop".
    expect(one[0]?.text).toBe("oat milk");
  });

  it("three devices editing one text agree in every merge order", () => {
    const { base, id } = sharedItem();
    const a = setText(base, new HybridClock("a", () => 2_000), id, "from a");
    const b = setText(base, new HybridClock("b", () => 2_000), id, "from b");
    const c = setText(base, new HybridClock("c", () => 2_000), id, "from c");

    const results = everyMergeOrder(a, b, c).map((state) => listItems(state));
    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]?.[0]?.text).toBe("from c");
  });

  it("three devices ticking and unticking agree in every merge order", () => {
    const { base, id } = sharedItem();
    const a = setDone(base, new HybridClock("a", () => 2_000), id, true);
    const b = setDone(base, new HybridClock("b", () => 2_500), id, false);
    const c = setDone(base, new HybridClock("c", () => 2_200), id, true);

    const results = everyMergeOrder(a, b, c).map((state) => listItems(state));
    for (const result of results) expect(result).toEqual(results[0]);
    // The edit with the latest stamp (device b, 2500) wins.
    expect(results[0]?.[0]?.done).toBe(false);
  });

  it("merging the same replica again changes nothing", () => {
    const { base, id } = sharedItem();
    const edited = setText(base, new HybridClock("phone", () => 2_000), id, "oat milk");
    const once = mergeChecklists(base, edited);
    const twice = mergeChecklists(once, edited);
    expect(listItems(twice)).toEqual(listItems(once));
  });
});
