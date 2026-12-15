import { describe, expect, it } from "vitest";
import { mulberry32, pick, randomInt } from "./prng";

describe("mulberry32", () => {
  it("produces the same sequence for the same seed", () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const first = Array.from({ length: 20 }, () => a());
    const second = Array.from({ length: 20 }, () => b());
    expect(first).toEqual(second);
  });

  it("produces different sequences for different seeds", () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    expect(Array.from({ length: 5 }, () => a())).not.toEqual(Array.from({ length: 5 }, () => b()));
  });

  it("stays within [0, 1)", () => {
    const random = mulberry32(7);
    for (let i = 0; i < 10_000; i++) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("randomInt and pick", () => {
  it("randomInt stays inside the range and reaches every value", () => {
    const random = mulberry32(3);
    const seen = new Set<number>();
    for (let i = 0; i < 1_000; i++) seen.add(randomInt(random, 5));
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it("pick returns an element of the array and rejects an empty one", () => {
    const random = mulberry32(9);
    expect(["x", "y", "z"]).toContain(pick(random, ["x", "y", "z"]));
    expect(() => pick(random, [])).toThrow();
  });
});
