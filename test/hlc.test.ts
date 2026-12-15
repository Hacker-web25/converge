import { describe, expect, it } from "vitest";
import { compareHlc, type Hlc } from "../src/hlc";

const stamp = (wall: number, counter: number, node: string): Hlc => ({ wall, counter, node });

describe("compareHlc", () => {
  it("orders by wall time first, ignoring counter and node", () => {
    expect(compareHlc(stamp(1, 9, "z"), stamp(2, 0, "a"))).toBeLessThan(0);
    expect(compareHlc(stamp(2, 0, "a"), stamp(1, 9, "z"))).toBeGreaterThan(0);
  });

  it("breaks wall-time ties with the counter", () => {
    expect(compareHlc(stamp(5, 1, "z"), stamp(5, 2, "a"))).toBeLessThan(0);
    expect(compareHlc(stamp(5, 2, "a"), stamp(5, 1, "z"))).toBeGreaterThan(0);
  });

  it("breaks counter ties with the node id so the order is total", () => {
    expect(compareHlc(stamp(5, 1, "a"), stamp(5, 1, "b"))).toBeLessThan(0);
    expect(compareHlc(stamp(5, 1, "b"), stamp(5, 1, "a"))).toBeGreaterThan(0);
  });

  it("returns 0 only for identical stamps", () => {
    expect(compareHlc(stamp(5, 1, "a"), stamp(5, 1, "a"))).toBe(0);
  });

  it("is antisymmetric", () => {
    const stamps = [stamp(1, 0, "a"), stamp(1, 0, "b"), stamp(1, 1, "a"), stamp(2, 0, "a")];
    for (const x of stamps) {
      for (const y of stamps) {
        expect(Math.sign(compareHlc(x, y)) + Math.sign(compareHlc(y, x))).toBe(0);
      }
    }
  });
});
