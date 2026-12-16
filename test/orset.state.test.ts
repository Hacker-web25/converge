import { describe, expect, it } from "vitest";
import { emptyOrSet } from "../src/orset";

describe("emptyOrSet", () => {
  it("has no adds and no removals", () => {
    const state = emptyOrSet();
    expect(state.adds.size).toBe(0);
    expect(state.removed.size).toBe(0);
  });

  it("returns an independent state each time", () => {
    const first = emptyOrSet();
    const second = emptyOrSet();
    expect(first).not.toBe(second);
    expect(first.adds).not.toBe(second.adds);
    expect(first.removed).not.toBe(second.removed);
  });

  it("is equal to any other empty set", () => {
    expect(emptyOrSet()).toEqual(emptyOrSet());
  });
});
