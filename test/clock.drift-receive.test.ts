import { describe, expect, it } from "vitest";
import { ClockDriftError, HybridClock } from "../src/clock";

function clockAt(wall: number, maxDrift?: number): { clock: HybridClock; set: (value: number) => void } {
  let t = wall;
  const clock = new HybridClock("a", () => t, maxDrift === undefined ? {} : { maxDrift });
  return { clock, set: (value) => (t = value) };
}

const stamp = (wall: number, counter = 0, node = "b") => ({ wall, counter, node });

describe("HybridClock.receive with a limit on drift", () => {
  it("takes in a stamp that is behind the wall clock", () => {
    const { clock } = clockAt(10_000, 1_000);
    expect(clock.receive(stamp(5_000, 3))).toEqual({ wall: 10_000, counter: 0, node: "a" });
  });

  it("takes in a stamp that is ahead by less than the limit", () => {
    const { clock } = clockAt(10_000, 1_000);
    expect(clock.receive(stamp(10_999, 4))).toEqual({ wall: 10_999, counter: 5, node: "a" });
  });

  it("takes in a stamp that is ahead by exactly the limit", () => {
    const { clock } = clockAt(10_000, 1_000);
    expect(clock.receive(stamp(11_000))).toEqual({ wall: 11_000, counter: 1, node: "a" });
  });

  it("refuses a stamp that is ahead by one millisecond more than the limit", () => {
    const { clock } = clockAt(10_000, 1_000);
    expect(() => clock.receive(stamp(11_001))).toThrow(ClockDriftError);
  });

  it("says which stamp, how far ahead and what the limit was", () => {
    const { clock } = clockAt(10_000, 1_000);
    const far = stamp(70_000, 2, "phone");
    try {
      clock.receive(far);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ClockDriftError);
      const drift = error as ClockDriftError;
      expect(drift.stamp).toEqual(far);
      expect(drift.aheadBy).toBe(60_000);
      expect(drift.limit).toBe(1_000);
      expect(drift.name).toBe("ClockDriftError");
      expect(drift.message).toBe("a stamp from phone is 1 min ahead of this device's clock, and the limit is 1 s");
    }
  });

  it("leaves the clock exactly as it was when it refuses", () => {
    const { clock } = clockAt(10_000, 1_000);
    clock.tick();
    clock.tick();
    const before = clock.current();
    expect(() => clock.receive(stamp(9_999_999, 8))).toThrow(ClockDriftError);
    expect(clock.current()).toEqual(before);
    expect(clock.tick()).toEqual({ wall: 10_000, counter: 2, node: "a" });
  });

  it("measures against the wall clock as it is now, not as it was when the clock was made", () => {
    const { clock, set } = clockAt(10_000, 1_000);
    expect(() => clock.receive(stamp(20_000))).toThrow(ClockDriftError);
    set(19_500);
    expect(clock.receive(stamp(20_000)).wall).toBe(20_000);
  });

  it("measures against the wall clock and not against what the clock has already issued", () => {
    const { clock, set } = clockAt(10_000, 1_000);
    clock.receive(stamp(10_900));
    set(10_000);
    expect(() => clock.receive(stamp(12_000))).toThrow(ClockDriftError);
  });

  it("refuses by the wall time alone, however low the counter", () => {
    const { clock } = clockAt(10_000, 1_000);
    expect(() => clock.receive(stamp(50_000, 0))).toThrow(ClockDriftError);
  });

  it("refuses everything ahead when the limit is zero, and takes the present", () => {
    const { clock } = clockAt(10_000, 0);
    expect(() => clock.receive(stamp(10_001))).toThrow(ClockDriftError);
    expect(clock.receive(stamp(10_000)).wall).toBe(10_000);
  });

  it("takes in any stamp when there is no limit", () => {
    const { clock } = clockAt(10_000);
    const far = 10_000 + 400 * 24 * 3_600_000;
    expect(clock.receive(stamp(far)).wall).toBe(far);
  });

  it("still issues stamps above everything it took in", () => {
    const { clock } = clockAt(10_000, 5_000);
    const taken = clock.receive(stamp(12_000, 7));
    const next = clock.tick();
    expect(next.wall).toBe(12_000);
    expect(next.counter).toBeGreaterThan(taken.counter);
  });
});
