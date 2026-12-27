import { describe, expect, it } from "vitest";
import { ClockDriftError, HybridClock } from "../src/clock";

const stamp = (wall: number, counter = 0, node = "a") => ({ wall, counter, node });

function clockAt(wall: number, maxDrift?: number): { clock: HybridClock; set: (value: number) => void } {
  let t = wall;
  const clock = new HybridClock("a", () => t, maxDrift === undefined ? {} : { maxDrift });
  return { clock, set: (value) => (t = value) };
}

describe("HybridClock.adopt", () => {
  it("takes in a stamp however far ahead it is, where receive would refuse it", () => {
    const { clock } = clockAt(10_000, 1_000);
    const far = stamp(10_000 + 365 * 24 * 3_600_000, 4);
    expect(() => clock.receive(far)).toThrow(ClockDriftError);
    expect(clock.adopt(far)).toEqual({ wall: far.wall, counter: 5, node: "a" });
  });

  it("moves the clock past the stamp it took in, as receive does", () => {
    const withReceive = clockAt(10_000);
    const withAdopt = clockAt(10_000);
    for (const own of [stamp(12_000, 3), stamp(9_000, 7), stamp(10_000, 1)]) {
      expect(withAdopt.clock.adopt(own)).toEqual(withReceive.clock.receive(own));
    }
  });

  it("makes the next stamp larger than the one adopted, even when the wall clock is far behind", () => {
    const { clock } = clockAt(10_000, 1_000);
    clock.adopt(stamp(500_000, 9));
    expect(clock.tick()).toEqual({ wall: 500_000, counter: 11, node: "a" });
  });

  it("goes on refusing other devices' stamps that are ahead of the wall clock afterwards", () => {
    const { clock } = clockAt(10_000, 1_000);
    clock.adopt(stamp(500_000));
    expect(() => clock.receive({ wall: 50_000, counter: 0, node: "b" })).toThrow(ClockDriftError);
  });

  it("takes in a stamp from the past without disturbing the clock", () => {
    const { clock } = clockAt(10_000, 1_000);
    expect(clock.adopt(stamp(2_000, 4))).toEqual({ wall: 10_000, counter: 0, node: "a" });
  });
});
