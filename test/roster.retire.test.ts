import { describe, expect, it } from "vitest";
import { countingRoster, emptyRoster, membersOf, retireDevice, type Roster } from "../src/roster";

const roster = (...names: string[]): Roster => new Set(names);

describe("retireDevice", () => {
  it("puts a device on the roster into the retired set, and leaves the roster alone", () => {
    const on = roster("a", "b", "c");
    const retired = retireDevice(on, emptyRoster(), "b");
    expect(membersOf(retired)).toEqual(["b"]);
    expect(membersOf(on)).toEqual(["a", "b", "c"]);
  });

  it("adds to what was retired before, and never changes the set it was given", () => {
    const before = roster("b");
    const after = retireDevice(roster("a", "b", "c"), before, "c");
    expect(membersOf(after)).toEqual(["b", "c"]);
    expect(membersOf(before)).toEqual(["b"]);
  });

  it("gives back the same set when the device is already retired, so what was worked out from it is kept", () => {
    const retired = roster("b");
    expect(retireDevice(roster("a", "b"), retired, "b")).toBe(retired);
  });

  it("refuses a device that is not on the roster, so a mistyped name retires nobody", () => {
    expect(() => retireDevice(roster("a", "b"), emptyRoster(), "phnoe")).toThrow(RangeError);
    expect(() => retireDevice(roster("a", "b"), emptyRoster(), "phnoe")).toThrow(/not on the roster/);
    expect(() => retireDevice(emptyRoster(), emptyRoster(), "a")).toThrow(RangeError);
  });
});

describe("countingRoster", () => {
  it("is the roster itself when nobody is retired, so a digest worked out for it is not worked out again", () => {
    const on = roster("a", "b");
    expect(countingRoster(on, emptyRoster())).toBe(on);
  });

  it("leaves out the devices that were retired", () => {
    expect(membersOf(countingRoster(roster("a", "b", "c"), roster("b")))).toEqual(["a", "c"]);
    expect(membersOf(countingRoster(roster("a", "b", "c"), roster("a", "c")))).toEqual(["b"]);
  });

  it("is empty when every device was retired", () => {
    expect(countingRoster(roster("a", "b"), roster("a", "b")).size).toBe(0);
  });

  it("ignores a retired name that is not on the roster, and gives the roster back", () => {
    const on = roster("a", "b");
    expect(countingRoster(on, roster("z"))).toBe(on);
  });

  it("does not change either set it was given", () => {
    const on = roster("a", "b", "c");
    const retired = roster("b");
    countingRoster(on, retired);
    expect(membersOf(on)).toEqual(["a", "b", "c"]);
    expect(membersOf(retired)).toEqual(["b"]);
  });
});
