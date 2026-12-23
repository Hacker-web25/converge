import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, removeItem, setText } from "../src/index";
import { digestOf } from "../src/digest";
import { bucketDigests, bucketOf, differingBuckets, itemsInBuckets } from "../src/buckets";
import { itemCount } from "../src/bundles";
import { fixedClock, listOf } from "./helpers/lists";

describe("itemsInBuckets", () => {
  it("holds exactly the items whose group was asked for", () => {
    const { state, ids } = listOf(100);
    const part = itemsInBuckets(state, 8, [2, 5]);
    const expected = ids.filter((id) => [2, 5].includes(bucketOf(id, 8)));
    expect([...part.fields.keys()].sort()).toEqual([...expected].sort());
    expect(expected.length).toBeGreaterThan(0);
    expect(expected.length).toBeLessThan(ids.length);
  });

  it("is empty for no groups, and for groups that are not there", () => {
    const { state } = listOf(50);
    expect(digestOf(itemsInBuckets(state, 8, []))).toBe(digestOf(emptyChecklist()));
    expect(digestOf(itemsInBuckets(state, 8, [8, 99, -1]))).toBe(digestOf(emptyChecklist()));
  });

  it("is the whole checklist when every group is asked for", () => {
    const { state } = listOf(50);
    expect(digestOf(itemsInBuckets(state, 8, [0, 1, 2, 3, 4, 5, 6, 7]))).toBe(digestOf(state));
  });

  it("takes removed items too, with their removals", () => {
    const { state, ids } = listOf(40);
    const id = ids[11] as string;
    const part = itemsInBuckets(removeItem(state, id), 8, [bucketOf(id, 8)]);
    expect(part.fields.has(id)).toBe(true);
    expect(part.items.removed.size).toBe(1);
  });

  it("gives, for each group, what the fingerprint of that group covers", () => {
    const { state } = listOf(80);
    const other = setText(state, fixedClock("a", 2_000), state.fields.keys().next().value as string, "edited");
    const differ = differingBuckets(bucketDigests(state, 8), bucketDigests(other, 8));
    expect(differ).toHaveLength(1);
    const left = itemsInBuckets(state, 8, differ);
    const right = itemsInBuckets(other, 8, differ);
    // The same items on both sides, and not the same checklists: that is what a difference is.
    expect([...left.fields.keys()].sort()).toEqual([...right.fields.keys()].sort());
    expect(digestOf(left)).not.toBe(digestOf(right));
  });

  it("brings two devices into step when each sends its items from the groups that differ", () => {
    const base = listOf(120).state;
    const ids = [...base.fields.keys()];
    const mine = addItem(setText(base, fixedClock("a", 2_000), ids[7] as string, "mine"), fixedClock("a", 3_000), "only here");
    const theirs = removeItem(setText(base, fixedClock("b", 2_500), ids[90] as string, "theirs"), ids[33] as string);
    const differ = differingBuckets(bucketDigests(mine.state, 16), bucketDigests(theirs, 16));
    expect(differ.length).toBeGreaterThan(0);
    expect(differ.length).toBeLessThan(16);
    const mineAfter = mergeChecklists(mine.state, itemsInBuckets(theirs, 16, differ));
    const theirsAfter = mergeChecklists(theirs, itemsInBuckets(mine.state, 16, differ));
    expect(digestOf(mineAfter)).toBe(digestOf(theirsAfter));
    expect(digestOf(mineAfter)).toBe(digestOf(mergeChecklists(mine.state, theirs)));
  });

  it("sends a small part of a big list when little has changed", () => {
    const base = listOf(1_000).state;
    const edited = setText(base, fixedClock("a", 2_000), [...base.fields.keys()][500] as string, "edited");
    const differ = differingBuckets(bucketDigests(base, 32), bucketDigests(edited, 32));
    expect(itemCount(itemsInBuckets(edited, 32, differ))).toBeLessThan(100);
  });
});
