import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";

function clockAt(wall: number): { clock: HybridClock; set: (value: number) => void } {
  let t = wall;
  return { clock: new HybridClock("a", () => t), set: (value) => (t = value) };
}

describe("HybridClock.aheadBy", () => {
  it("is how many milliseconds a stamp is ahead of the wall clock", () => {
    const { clock } = clockAt(10_000);
    expect(clock.aheadBy({ wall: 12_500, counter: 0, node: "b" })).toBe(2_500);
  });

  it("is zero for a stamp made at this very moment", () => {
    const { clock } = clockAt(10_000);
    expect(clock.aheadBy({ wall: 10_000, counter: 0, node: "b" })).toBe(0);
  });

  it("is negative for a stamp from the past", () => {
    const { clock } = clockAt(10_000);
    expect(clock.aheadBy({ wall: 9_000, counter: 0, node: "b" })).toBe(-1_000);
  });

  it("follows the wall clock as it moves", () => {
    const { clock, set } = clockAt(10_000);
    const stamp = { wall: 15_000, counter: 0, node: "b" };
    expect(clock.aheadBy(stamp)).toBe(5_000);
    set(14_000);
    expect(clock.aheadBy(stamp)).toBe(1_000);
  });

  it("looks only at the wall time, not the counter or the node", () => {
    const { clock } = clockAt(10_000);
    expect(clock.aheadBy({ wall: 11_000, counter: 99, node: "zzz" })).toBe(1_000);
    expect(clock.aheadBy({ wall: 11_000, counter: 0, node: "a" })).toBe(1_000);
  });

  it("is measured against the wall clock, not against what the clock has already issued", () => {
    const { clock, set } = clockAt(50_000);
    clock.tick();
    set(10_000);
    expect(clock.aheadBy({ wall: 12_000, counter: 0, node: "b" })).toBe(2_000);
  });

  it("changes nothing in the clock", () => {
    const { clock } = clockAt(10_000);
    clock.tick();
    const before = clock.current();
    clock.aheadBy({ wall: 99_000, counter: 5, node: "b" });
    expect(clock.current()).toEqual(before);
  });
});
