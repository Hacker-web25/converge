import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";

describe("HybridClock maxDrift option", () => {
  it("takes in everything when no limit is given", () => {
    expect(new HybridClock("a", () => 0).maxDrift).toBe(Infinity);
  });

  it("keeps the limit it was given", () => {
    expect(new HybridClock("a", () => 0, { maxDrift: 5_000 }).maxDrift).toBe(5_000);
  });

  it("allows a limit of zero and a limit of Infinity", () => {
    expect(new HybridClock("a", () => 0, { maxDrift: 0 }).maxDrift).toBe(0);
    expect(new HybridClock("a", () => 0, { maxDrift: Infinity }).maxDrift).toBe(Infinity);
  });

  it("treats an options object with no limit like no options", () => {
    expect(new HybridClock("a", () => 0, {}).maxDrift).toBe(Infinity);
  });

  it("refuses a negative limit", () => {
    expect(() => new HybridClock("a", () => 0, { maxDrift: -1 })).toThrow(RangeError);
  });

  it("refuses a limit that is not a number", () => {
    expect(() => new HybridClock("a", () => 0, { maxDrift: Number.NaN })).toThrow(/maxDrift/);
    expect(() => new HybridClock("a", () => 0, { maxDrift: "5" as unknown as number })).toThrow(/maxDrift/);
  });

  it("does not change how a clock without a limit stamps", () => {
    let t = 1_000;
    const clock = new HybridClock("a", () => t, { maxDrift: 10 });
    expect(clock.tick()).toEqual({ wall: 1_000, counter: 0, node: "a" });
    t = 1_001;
    expect(clock.tick()).toEqual({ wall: 1_001, counter: 0, node: "a" });
  });
});
