import { describe, expect, it } from "vitest";
import { addItem, decodeChecklist, emptyChecklist, encodeChecklist, mergeChecklists, removeItem, setText } from "../src/index";
import { digestOf } from "../src/digest";
import { restrictTo } from "../src/bundles";
import { fixedClock, listOf } from "./helpers/lists";

describe("restrictTo", () => {
  it("keeps only the items asked for", () => {
    const { state, ids } = listOf(4);
    const part = restrictTo(state, new Set([ids[1] as string, ids[3] as string]));
    expect([...part.fields.keys()].sort()).toEqual([ids[1], ids[3]].sort());
    expect([...part.items.adds.values()].sort()).toEqual([ids[1], ids[3]].sort());
  });

  it("is empty for no items, and for items the checklist has never heard of", () => {
    const { state } = listOf(3);
    expect(digestOf(restrictTo(state, new Set()))).toBe(digestOf(emptyChecklist()));
    expect(digestOf(restrictTo(state, new Set(["nobody"])))).toBe(digestOf(emptyChecklist()));
  });

  it("is the whole checklist for all of its items", () => {
    const { state, ids } = listOf(5);
    expect(digestOf(restrictTo(state, new Set(ids)))).toBe(digestOf(state));
  });

  it("takes an item's removals with it, and leaves other items' removals behind", () => {
    const { state, ids } = listOf(3);
    const [first, second] = [ids[0] as string, ids[1] as string];
    const removed = removeItem(removeItem(state, first), second);
    const part = restrictTo(removed, new Set([first]));
    expect(part.items.removed.size).toBe(1);
    expect([...part.items.removed].every((tag) => part.items.adds.has(tag))).toBe(true);
  });

  it("makes something that can be saved and read back, even when the checklist has removals", () => {
    const { state, ids } = listOf(6);
    const removed = removeItem(removeItem(state, ids[2] as string), ids[4] as string);
    const part = restrictTo(removed, new Set([ids[2] as string, ids[3] as string, ids[4] as string]));
    const read = decodeChecklist(encodeChecklist(part));
    expect(read.ok).toBe(true);
    if (read.ok) expect(digestOf(read.state)).toBe(digestOf(part));
  });

  it("keeps an item's registers as they are, with their stamps", () => {
    const { state, ids } = listOf(2);
    const changed = setText(state, fixedClock("a", 5_000), ids[0] as string, "later");
    const part = restrictTo(changed, new Set([ids[0] as string]));
    expect(part.fields.get(ids[0] as string)).toBe(changed.fields.get(ids[0] as string));
  });

  it("does not change the checklist it was taken from", () => {
    const { state, ids } = listOf(3);
    const before = digestOf(state);
    restrictTo(state, new Set([ids[0] as string]));
    expect(digestOf(state)).toBe(before);
  });

  it("splits into parts that merge back into the whole", () => {
    const { state, ids } = listOf(8);
    const removed = removeItem(state, ids[5] as string);
    const left = restrictTo(removed, new Set(ids.slice(0, 4)));
    const right = restrictTo(removed, new Set(ids.slice(4)));
    expect(digestOf(mergeChecklists(left, right))).toBe(digestOf(removed));
    expect(digestOf(mergeChecklists(right, left))).toBe(digestOf(removed));
  });

  it("gives another checklist what it lacks about those items and nothing more", () => {
    const { state, ids } = listOf(4);
    const other = addItem(emptyChecklist(), fixedClock("b"), "bread").state;
    const merged = mergeChecklists(other, restrictTo(state, new Set([ids[2] as string])));
    expect([...merged.fields.keys()].sort()).toEqual([ids[2], ...other.fields.keys()].sort());
  });
});
