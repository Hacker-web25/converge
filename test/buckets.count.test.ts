import { describe, expect, it } from "vitest";
import { MAX_BUCKETS, MIN_BUCKETS, bucketCount, bucketOf, isBucketCount } from "../src/buckets";
import { listOf } from "./helpers/lists";

describe("bucketCount", () => {
  it("is the least for an empty list and for a small one", () => {
    expect(bucketCount(0)).toBe(MIN_BUCKETS);
    expect(bucketCount(1)).toBe(MIN_BUCKETS);
    expect(bucketCount(64)).toBe(MIN_BUCKETS);
  });

  it("doubles when the list has gone past what the current count suits", () => {
    expect(bucketCount(65)).toBe(16);
    expect(bucketCount(256)).toBe(16);
    expect(bucketCount(257)).toBe(32);
    expect(bucketCount(1_024)).toBe(32);
    expect(bucketCount(1_025)).toBe(64);
  });

  it("stays near the square root of the number of items", () => {
    for (const items of [100, 1_000, 10_000, 100_000]) {
      const count = bucketCount(items);
      expect(count).toBeGreaterThanOrEqual(Math.sqrt(items));
      expect(count).toBeLessThan(2 * Math.sqrt(items));
    }
  });

  it("is always a power of two and never goes down as the list grows", () => {
    let last = 0;
    for (let items = 0; items <= 20_000; items += 7) {
      const count = bucketCount(items);
      expect(Number.isInteger(Math.log2(count))).toBe(true);
      expect(count).toBeGreaterThanOrEqual(last);
      last = count;
    }
  });

  it("stops at the most", () => {
    expect(bucketCount(MAX_BUCKETS * MAX_BUCKETS)).toBe(MAX_BUCKETS);
    expect(bucketCount(Number.MAX_SAFE_INTEGER)).toBe(MAX_BUCKETS);
  });

  it("refuses a count of items that is not a whole number, 0 or more", () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => bucketCount(bad), String(bad)).toThrow(RangeError);
    }
  });
});

describe("bucketOf", () => {
  it("gives a whole number from 0 up to the count", () => {
    for (const id of listOf(200).ids) {
      for (const count of [1, 8, 16, 100]) {
        const bucket = bucketOf(id, count);
        expect(Number.isInteger(bucket)).toBe(true);
        expect(bucket).toBeGreaterThanOrEqual(0);
        expect(bucket).toBeLessThan(count);
      }
    }
  });

  it("gives the same answer every time for the same id and count", () => {
    expect(bucketOf("1000:3:phone", 32)).toBe(bucketOf("1000:3:phone", 32));
  });

  it("puts everything in the one group when there is one group", () => {
    for (const id of listOf(20).ids) expect(bucketOf(id, 1)).toBe(0);
  });

  it("spreads items out evenly enough that no group is much bigger than the rest", () => {
    const { ids } = listOf(4_000);
    const sizes = new Array<number>(16).fill(0);
    for (const id of ids) sizes[bucketOf(id, 16)] = (sizes[bucketOf(id, 16)] as number) + 1;
    // 250 each on average; a fair split of 4000 into 16 stays well inside 190 to 310.
    for (const size of sizes) {
      expect(size).toBeGreaterThan(190);
      expect(size).toBeLessThan(310);
    }
  });

  it("spreads items out when they were all made by one device in the same millisecond", () => {
    const sizes = new Array<number>(8).fill(0);
    for (const id of listOf(800, "phone", 1_700_000_000_000).ids) sizes[bucketOf(id, 8)] = (sizes[bucketOf(id, 8)] as number) + 1;
    expect(Math.min(...sizes)).toBeGreaterThan(60);
    expect(Math.max(...sizes)).toBeLessThan(140);
  });

  it("handles ids that are not tags, empty ones and ones with odd characters", () => {
    for (const id of ["", "x", "ü", "😀", "__proto__", "a:b:c", "\u0000"]) {
      const bucket = bucketOf(id, 8);
      expect(bucket).toBeGreaterThanOrEqual(0);
      expect(bucket).toBeLessThan(8);
    }
  });

  it("refuses a count that is not a whole number of 1 or more", () => {
    for (const bad of [0, -3, 2.5, Number.NaN]) {
      expect(() => bucketOf("x", bad), String(bad)).toThrow(RangeError);
    }
  });
});

describe("isBucketCount", () => {
  it("accepts whole numbers from 1 up to the most", () => {
    for (const count of [1, 2, 3, 8, 100, MAX_BUCKETS - 1, MAX_BUCKETS]) expect(isBucketCount(count), String(count)).toBe(true);
  });

  it("refuses anything else", () => {
    for (const count of [0, -1, MAX_BUCKETS + 1, 1.5, 8.000001, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_VALUE]) {
      expect(isBucketCount(count), String(count)).toBe(false);
    }
  });
});
