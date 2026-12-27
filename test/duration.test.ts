import { describe, expect, it } from "vitest";
import { describeDuration } from "../src/duration";

const S = 1_000;
const MIN = 60 * S;
const H = 60 * MIN;
const D = 24 * H;

describe("describeDuration", () => {
  it("says seconds on their own", () => {
    expect(describeDuration(1 * S)).toBe("1 s");
    expect(describeDuration(45 * S)).toBe("45 s");
    expect(describeDuration(59 * S)).toBe("59 s");
  });

  it("says minutes with the seconds that go with them", () => {
    expect(describeDuration(60 * S)).toBe("1 min");
    expect(describeDuration(90 * S)).toBe("1 min 30 s");
    expect(describeDuration(5 * MIN + 1 * S)).toBe("5 min 1 s");
  });

  it("says hours with the minutes that go with them, and drops the seconds", () => {
    expect(describeDuration(1 * H)).toBe("1 h");
    expect(describeDuration(3 * H + 12 * MIN + 59 * S)).toBe("3 h 12 min");
    expect(describeDuration(1 * H + 59 * S)).toBe("1 h");
  });

  it("says days with the hours that go with them, and drops the rest", () => {
    expect(describeDuration(1 * D)).toBe("1 d");
    expect(describeDuration(2 * D + 4 * H + 30 * MIN)).toBe("2 d 4 h");
    expect(describeDuration(2 * D + 5 * MIN)).toBe("2 d");
  });

  it("counts whole days, even when the hours that follow are more than half a day", () => {
    expect(describeDuration(1 * D + 13 * H)).toBe("1 d 13 h");
    expect(describeDuration(1 * D + 23 * H + 59 * MIN)).toBe("1 d 23 h");
    expect(describeDuration(36 * H)).toBe("1 d 12 h");
  });

  it("goes on counting days for a year and more", () => {
    expect(describeDuration(365 * D)).toBe("365 d");
    expect(describeDuration(400 * D + 6 * H)).toBe("400 d 6 h");
  });

  it("rounds down to whole seconds", () => {
    expect(describeDuration(1_999)).toBe("1 s");
    expect(describeDuration(59_999)).toBe("59 s");
  });

  it("says that less than a second is under a second", () => {
    expect(describeDuration(0)).toBe("under 1 s");
    expect(describeDuration(999)).toBe("under 1 s");
  });

  it("has no words for a negative length", () => {
    expect(() => describeDuration(-1)).toThrow(RangeError);
  });

  it("has no words for a length that is not a finite number", () => {
    expect(() => describeDuration(Number.NaN)).toThrow(RangeError);
    expect(() => describeDuration(Infinity)).toThrow(RangeError);
  });
});
