import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import type { Hlc } from "../src/hlc";
import { parseTag, tagOf } from "../src/orset";

describe("parseTag", () => {
  it("reads back the stamp that tagOf wrote", () => {
    const stamp: Hlc = { wall: 1_765_000_000_000, counter: 7, node: "phone" };
    expect(parseTag(tagOf(stamp))).toEqual(stamp);
  });

  it("round-trips every stamp a clock issues", () => {
    const clock = new HybridClock("laptop", () => 1_000);
    for (let i = 0; i < 100; i++) {
      const stamp = clock.tick();
      expect(parseTag(tagOf(stamp))).toEqual(stamp);
    }
  });

  it("keeps colons that are part of the node id", () => {
    const stamp: Hlc = { wall: 5, counter: 1, node: "device:42:b" };
    expect(parseTag(tagOf(stamp))).toEqual(stamp);
  });

  it("keeps an empty node id", () => {
    const stamp: Hlc = { wall: 5, counter: 1, node: "" };
    expect(parseTag(tagOf(stamp))).toEqual(stamp);
  });

  it("returns undefined for strings that are not tags", () => {
    expect(parseTag("")).toBeUndefined();
    expect(parseTag("milk")).toBeUndefined();
    expect(parseTag("12:34")).toBeUndefined();
    expect(parseTag("a:1:node")).toBeUndefined();
    expect(parseTag("1:b:node")).toBeUndefined();
    expect(parseTag("-1:2:node")).toBeUndefined();
  });
});
