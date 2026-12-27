import { describe, expect, it } from "vitest";
import { nameList, refusedByMessage, refusedMessage } from "../src/web/clock-notice";

const MIN = 60_000;
const HOUR = 60 * MIN;
const gap = (device: string, aheadBy: number, limit = 5 * MIN) => ({ device, aheadBy, limit });

describe("nameList", () => {
  it("writes none, one, two and three names", () => {
    expect(nameList([])).toBe("");
    expect(nameList(["a"])).toBe("a");
    expect(nameList(["a", "b"])).toBe("a and b");
    expect(nameList(["a", "b", "c"])).toBe("a, b and c");
  });

  it("counts the names past three", () => {
    expect(nameList(["a", "b", "c", "d"])).toBe("a, b, c and 1 more");
    expect(nameList(["a", "b", "c", "d", "e", "f"])).toBe("a, b, c and 3 more");
  });
});

describe("refusedMessage", () => {
  it("says nothing when no device was refused", () => {
    expect(refusedMessage([])).toBe("");
  });

  it("names the device, how far ahead its clock is and what this one allows", () => {
    expect(refusedMessage([gap("laptop", 3 * HOUR + 12 * MIN)])).toBe(
      "Changes from laptop were left out: its clock is 3 h 12 min ahead of this one, and this device allows 5 min. " +
        "Check the date and time on both.",
    );
  });

  it("says how many devices, which, and the most they are ahead", () => {
    expect(refusedMessage([gap("a", 10 * MIN), gap("b", HOUR), gap("c", 20 * MIN)])).toBe(
      "Changes from 3 devices (a, b and c) were left out: their clocks are too far ahead of this one, up to 1 h. " +
        "Check the date and time on this device and on them.",
    );
  });

  it("does not list every name when there are many", () => {
    const text = refusedMessage(["a", "b", "c", "d", "e"].map((name) => gap(name, HOUR)));
    expect(text).toContain("(a, b, c and 2 more)");
  });
});

describe("refusedByMessage", () => {
  it("says nothing when no device refused this one", () => {
    expect(refusedByMessage([])).toBe("");
  });

  it("names the device that refused, how far ahead this device looked to it, and what it allows", () => {
    expect(refusedByMessage([gap("phone", HOUR)])).toBe(
      "phone would not take in this device's changes: they looked 1 h ahead of its clock, and it allows 5 min. " +
        "Check the date and time on this device.",
    );
  });

  it("says how many devices, which, and the most they saw", () => {
    expect(refusedByMessage([gap("a", HOUR), gap("b", 2 * HOUR)])).toBe(
      "2 devices (a and b) would not take in this device's changes: they looked up to 2 h ahead of their clocks. " +
        "Check the date and time on this device.",
    );
  });
});
