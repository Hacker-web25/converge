import { describe, expect, it } from "vitest";
import { byCode } from "../src/order";

describe("byCode", () => {
  it("orders by code unit, so capitals come before lower-case letters", () => {
    // A locale-aware comparison would put "alpha" first, and the answer would
    // depend on the language the device is set to.
    expect(byCode("Zed", "alpha")).toBeLessThan(0);
    expect(byCode("alpha", "Zed")).toBeGreaterThan(0);
  });

  it("compares digits as characters, not as numbers", () => {
    expect(byCode("10", "9")).toBeLessThan(0);
    expect(byCode("1000:10:a", "1000:9:a")).toBeLessThan(0);
  });

  it("puts a digit before a colon, and a colon before a letter", () => {
    expect(byCode("10:a", "1:a")).toBeLessThan(0);
    expect(byCode("1:a", "1:b")).toBeLessThan(0);
    expect(byCode("1:", "1a")).toBeLessThan(0);
  });

  it("puts a string before a longer one that starts with it", () => {
    expect(byCode("tag", "tags")).toBeLessThan(0);
    expect(byCode("tags", "tag")).toBeGreaterThan(0);
  });

  it("says equal for equal strings, and sorts the same list the same way every time", () => {
    expect(byCode("same", "same")).toBe(0);
    const words = ["b", "B", "a", "A", "10", "9", "é", "e", ""];
    expect([...words].sort(byCode)).toEqual(["", "10", "9", "A", "B", "a", "b", "e", "é"]);
    expect([...words].reverse().sort(byCode)).toEqual([...words].sort(byCode));
  });
});
