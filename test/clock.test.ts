import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { compareHlc } from "../src/hlc";

/** A wall clock the test moves by hand. */
function manualTime(start: number) {
  let t = start;
  return {
    now: () => t,
    set: (value: number) => {
      t = value;
    },
  };
}

describe("HybridClock.tick", () => {
  it("uses the wall time with counter 0 when time moves forward", () => {
    const time = manualTime(1_000);
    const clock = new HybridClock("a", time.now);
    expect(clock.tick()).toEqual({ wall: 1_000, counter: 0, node: "a" });
    time.set(1_005);
    expect(clock.tick()).toEqual({ wall: 1_005, counter: 0, node: "a" });
  });

  it("bumps the counter when two events share the same millisecond", () => {
    const time = manualTime(1_000);
    const clock = new HybridClock("a", time.now);
    clock.tick();
    expect(clock.tick()).toEqual({ wall: 1_000, counter: 1, node: "a" });
    expect(clock.tick()).toEqual({ wall: 1_000, counter: 2, node: "a" });
  });

  it("keeps increasing when the wall clock steps backwards", () => {
    const time = manualTime(2_000);
    const clock = new HybridClock("a", time.now);
    const first = clock.tick();
    time.set(1_500); // NTP correction, or someone changed the phone's time
    const second = clock.tick();
    expect(compareHlc(second, first)).toBeGreaterThan(0);
    expect(second.wall).toBe(2_000);
  });

  it("resets the counter once the wall clock catches up again", () => {
    const time = manualTime(2_000);
    const clock = new HybridClock("a", time.now);
    clock.tick();
    clock.tick();
    time.set(2_001);
    expect(clock.tick()).toEqual({ wall: 2_001, counter: 0, node: "a" });
  });

  it("issues strictly increasing stamps over a jumpy clock", () => {
    const readings = [100, 100, 99, 250, 250, 180, 181, 181, 400, 10];
    let i = 0;
    const clock = new HybridClock("a", () => readings[i++] ?? 0);
    let previous = clock.tick();
    for (let n = 1; n < readings.length; n++) {
      const next = clock.tick();
      expect(compareHlc(next, previous)).toBeGreaterThan(0);
      previous = next;
    }
  });
});
