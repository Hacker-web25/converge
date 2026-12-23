import { describe, expect, it } from "vitest";
import { itemCount } from "../src/bundles";
import { bucketOf } from "../src/buckets";
import { emptyChecklist } from "../src/index";
import { bucketRuns } from "../src/pieces";
import { listOf } from "./helpers/lists";

/** How many items of `state` sit in each of `count` groups. */
function sizesOf(state: ReturnType<typeof listOf>["state"], count: number): number[] {
  const sizes = Array<number>(count).fill(0);
  for (const id of state.fields.keys()) sizes[bucketOf(id, count)]! += 1;
  return sizes;
}

describe("bucketRuns", () => {
  const { state } = listOf(300);
  const count = 16;
  const sizes = sizesOf(state, count);
  const all = [...Array(count).keys()];

  it("makes no runs when there are no groups to send", () => {
    expect(bucketRuns(state, count, [], 50)).toEqual([]);
    expect(bucketRuns(emptyChecklist(), count, [], 50)).toEqual([]);
  });

  it("puts everything in one run when it fits", () => {
    expect(bucketRuns(state, count, all, 300)).toEqual([all]);
    expect(bucketRuns(state, count, all, 10_000)).toEqual([all]);
  });

  it("names every group once, lowest first, however they were given", () => {
    const given = [9, 3, 3, 12, 0, 9];
    const runs = bucketRuns(state, count, given, 40);
    expect(runs.flat()).toEqual([0, 3, 9, 12]);
  });

  it("keeps the items of each run within the size asked for", () => {
    for (const max of [30, 40, 75, 120]) {
      const runs = bucketRuns(state, count, all, max);
      for (const run of runs) {
        const items = run.reduce((sum, bucket) => sum + sizes[bucket]!, 0);
        // a run only goes over by being a single group that is too big by itself
        expect(items <= max || run.length === 1, `max ${max}, run ${run}`).toBe(true);
      }
      expect(runs.flat()).toEqual(all);
    }
  });

  it("starts a new run only when the next group would not fit", () => {
    const runs = bucketRuns(state, count, all, 60);
    for (let i = 0; i + 1 < runs.length; i++) {
      const items = runs[i]!.reduce((sum, bucket) => sum + sizes[bucket]!, 0);
      const next = sizes[runs[i + 1]![0]!]!;
      expect(items + next, `run ${i}`).toBeGreaterThan(60);
    }
  });

  it("never cuts a group, even one with more items than a run may hold", () => {
    const biggest = Math.max(...sizes);
    const runs = bucketRuns(state, count, all, 1);
    expect(runs.flat()).toEqual(all);
    const heavy = runs.find((run) => run.some((bucket) => sizes[bucket] === biggest))!;
    expect(heavy.reduce((sum, bucket) => sum + sizes[bucket]!, 0)).toBe(biggest);
    expect(biggest).toBeGreaterThan(1);
  });

  it("never makes a run with no groups in it", () => {
    for (const max of [1, 2, 7, 60, 10_000]) {
      for (const run of bucketRuns(state, count, all, max)) expect(run.length, `max ${max}`).toBeGreaterThan(0);
    }
  });

  it("keeps groups with no items in the run that is open", () => {
    const one = listOf(1).state;
    const only = bucketOf([...one.fields.keys()][0]!, 8);
    const runs = bucketRuns(one, 8, [...Array(8).keys()], 1);
    expect(runs.flat()).toEqual([...Array(8).keys()]);
    expect(runs.filter((run) => run.includes(only))).toHaveLength(1);
    expect(itemCount(one)).toBe(1);
  });

  it("refuses a size that is not a whole number of at least one item", () => {
    for (const bad of [0, -3, 2.5, Number.NaN]) {
      expect(() => bucketRuns(state, count, all, bad), String(bad)).toThrow(RangeError);
    }
  });
});
