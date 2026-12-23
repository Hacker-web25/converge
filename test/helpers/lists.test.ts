import { describe, expect, it } from "vitest";
import { digestOf } from "../../src/digest";
import { listOf, listOfOneByOne } from "./lists";

describe("listOf", () => {
  it("makes the same checklist, with the same ids and clock, as adding the items one at a time", () => {
    for (const [count, node, wall] of [[0, "a", 1_000], [1, "a", 1_000], [40, "phone", 7_000]] as const) {
      const quick = listOf(count, node, wall);
      const slow = listOfOneByOne(count, node, wall);
      expect(quick.ids).toEqual(slow.ids);
      expect(digestOf(quick.state)).toBe(digestOf(slow.state));
      expect(quick.clock.tick()).toEqual(slow.clock.tick());
    }
  });

  it("makes a very long list quickly", () => {
    const started = Date.now();
    expect(listOf(30_000).state.fields.size).toBe(30_000);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});
