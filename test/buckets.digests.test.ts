import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, removeItem, setDone, setText } from "../src/index";
import { FINGERPRINT_LENGTH, bucketDigests, bucketOf, differingBuckets } from "../src/buckets";
import { fixedClock, listOf } from "./helpers/lists";

describe("bucketDigests", () => {
  it("is 14 hex digits for each group", () => {
    const { state } = listOf(30);
    for (const count of [1, 8, 16]) {
      const text = bucketDigests(state, count);
      expect(text).toHaveLength(count * FINGERPRINT_LENGTH);
      expect(text).toMatch(/^[0-9a-f]+$/);
    }
  });

  it("is the same for an empty checklist on every device, and the same in every empty group", () => {
    const text = bucketDigests(emptyChecklist(), 8);
    expect(text).toBe(bucketDigests(emptyChecklist(), 8));
    const first = text.slice(0, FINGERPRINT_LENGTH);
    for (let at = 0; at < text.length; at += FINGERPRINT_LENGTH) expect(text.slice(at, at + FINGERPRINT_LENGTH)).toBe(first);
  });

  it("is the same for equal checklists however they were put together", () => {
    const a = listOf(20, "a").state;
    const b = listOf(20, "b").state;
    expect(bucketDigests(mergeChecklists(a, b), 16)).toBe(bucketDigests(mergeChecklists(b, a), 16));
  });

  it("changes the one group an edited item is in, and no other", () => {
    const { state, ids } = listOf(60);
    const id = ids[17] as string;
    const next = setText(state, fixedClock("a", 2_000), id, "edited");
    expect(differingBuckets(bucketDigests(state, 16), bucketDigests(next, 16))).toEqual([bucketOf(id, 16)]);
  });

  it("changes the group of an item whose done flag changed", () => {
    const { state, ids } = listOf(60);
    const id = ids[3] as string;
    const next = setDone(state, fixedClock("a", 2_000), id, true);
    expect(differingBuckets(bucketDigests(state, 8), bucketDigests(next, 8))).toEqual([bucketOf(id, 8)]);
  });

  it("changes the group of an item that was removed", () => {
    const { state, ids } = listOf(60);
    const id = ids[40] as string;
    const next = removeItem(state, id);
    expect(differingBuckets(bucketDigests(state, 16), bucketDigests(next, 16))).toEqual([bucketOf(id, 16)]);
  });

  it("changes the groups of the items that were added", () => {
    const { state } = listOf(60);
    const one = addItem(state, fixedClock("b", 2_000), "new");
    const two = addItem(one.state, fixedClock("b", 3_000), "newer");
    const wanted = new Set([bucketOf(one.id, 16), bucketOf(two.id, 16)]);
    expect(differingBuckets(bucketDigests(state, 16), bucketDigests(two.state, 16))).toEqual([...wanted].sort((x, y) => x - y));
  });

  it("is different for two checklists that differ in every item", () => {
    const left = bucketDigests(listOf(200, "a").state, 8);
    const right = bucketDigests(listOf(200, "b").state, 8);
    expect(differingBuckets(left, right)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("is worked out once for a state and a count", () => {
    const { state } = listOf(10);
    expect(bucketDigests(state, 8)).toBe(bucketDigests(state, 8));
    expect(bucketDigests(state, 8)).not.toBe(bucketDigests(state, 16));
  });

  it("leaves every group empty but the one the only item is in", () => {
    const { state, ids } = listOf(1);
    const text = bucketDigests(state, 8);
    const empty = bucketDigests(emptyChecklist(), 8);
    expect(differingBuckets(text, empty)).toEqual([bucketOf(ids[0] as string, 8)]);
  });
});

describe("differingBuckets", () => {
  const piece = (digit: string) => digit.repeat(FINGERPRINT_LENGTH);

  it("is empty for the same fingerprints", () => {
    expect(differingBuckets(piece("a") + piece("b"), piece("a") + piece("b"))).toEqual([]);
    expect(differingBuckets("", "")).toEqual([]);
  });

  it("names the groups that differ, counting from 0", () => {
    const mine = piece("a") + piece("b") + piece("c") + piece("d");
    const theirs = piece("a") + piece("x") + piece("c") + piece("y");
    expect(differingBuckets(mine, theirs)).toEqual([1, 3]);
  });

  it("sees a difference in a single digit", () => {
    const mine = piece("a") + "0".repeat(FINGERPRINT_LENGTH - 1) + "1";
    const theirs = piece("a") + "0".repeat(FINGERPRINT_LENGTH - 1) + "2";
    expect(differingBuckets(mine, theirs)).toEqual([1]);
  });

  it("refuses fingerprints made for different numbers of groups", () => {
    expect(() => differingBuckets(piece("a"), piece("a") + piece("b"))).toThrow(RangeError);
  });

  it("refuses fingerprints that are not whole pieces", () => {
    expect(() => differingBuckets("abc", "abd")).toThrow(RangeError);
  });
});
