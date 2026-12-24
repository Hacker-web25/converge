import { describe, expect, it } from "vitest";
import { retryDelay } from "../src/web/backoff";
import { mulberry32 } from "./helpers/prng";

const lowest = (attempt: number, options = {}): number => retryDelay(attempt, { ...options, random: () => 0 });
const highest = (attempt: number, options = {}): number => retryDelay(attempt, { ...options, random: () => 0.999999 });

describe("retryDelay", () => {
  it("doubles with each attempt from the base: the top of the range is 500, 1000, 2000 and so on", () => {
    expect([0, 1, 2, 3, 4].map((attempt) => highest(attempt))).toEqual([500, 1000, 2000, 4000, 8000]);
  });

  it("is between half and all of that, so devices that fail together do not come back together", () => {
    expect([0, 1, 2, 3].map((attempt) => lowest(attempt))).toEqual([250, 500, 1000, 2000]);
    expect(retryDelay(2, { random: () => 0.5 })).toBe(1500);
  });

  it("stops growing at the maximum", () => {
    expect(highest(6)).toBe(30_000);
    expect(lowest(6)).toBe(15_000);
    expect(highest(1000)).toBe(30_000);
    expect(highest(1e9)).toBe(30_000);
  });

  it("takes its own base and maximum", () => {
    expect(highest(0, { base: 100 })).toBe(100);
    expect(highest(3, { base: 100 })).toBe(800);
    expect(highest(3, { base: 100, max: 300 })).toBe(300);
    expect(lowest(3, { base: 100, max: 300 })).toBe(150);
  });

  it("treats a negative or fractional attempt as the nearest whole one at or above 0", () => {
    expect(highest(-5)).toBe(500);
    expect(highest(2.9)).toBe(2000);
  });

  it("never gives a wait outside the range, whatever the generator gives", () => {
    expect(retryDelay(3, { random: () => -5 })).toBe(2000);
    expect(retryDelay(3, { random: () => 7 })).toBe(4000);
    expect(retryDelay(3, { random: () => Number.NaN })).toBe(4000);
  });

  it("spreads the waits over the whole range", () => {
    const random = mulberry32(7);
    const waits = Array.from({ length: 2000 }, () => retryDelay(4, { random }));
    expect(Math.min(...waits)).toBeLessThan(4300);
    expect(Math.max(...waits)).toBeGreaterThan(7700);
    expect(Math.min(...waits)).toBeGreaterThanOrEqual(4000);
    expect(Math.max(...waits)).toBeLessThanOrEqual(8000);
  });
});
