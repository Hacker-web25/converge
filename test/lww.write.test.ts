import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { compareHlc } from "../src/hlc";
import { writeRegister } from "../src/lww";

describe("writeRegister", () => {
  it("keeps the value and stamps it with the writer's node id", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const reg = writeRegister(clock, "buy milk");
    expect(reg.value).toBe("buy milk");
    expect(reg.stamp).toEqual({ wall: 1_000, counter: 0, node: "phone" });
  });

  it("gives later writes strictly greater stamps, even with a frozen clock", () => {
    const clock = new HybridClock("phone", () => 1_000);
    const first = writeRegister(clock, "buy milk");
    const second = writeRegister(clock, "buy oat milk");
    expect(compareHlc(second.stamp, first.stamp)).toBeGreaterThan(0);
  });

  it("works for any value type", () => {
    const clock = new HybridClock("phone", () => 1_000);
    expect(writeRegister(clock, true).value).toBe(true);
    expect(writeRegister(clock, { qty: 2 }).value).toEqual({ qty: 2 });
  });
});
