import { describe, expect, it } from "vitest";
import type { Hlc } from "../src/hlc";
import { mergeRegister, type LwwRegister } from "../src/lww";

const reg = (value: string, wall: number, counter: number, node: string): LwwRegister<string> => ({
  value,
  stamp: { wall, counter, node } satisfies Hlc,
});

describe("mergeRegister", () => {
  it("keeps the write with the later wall time", () => {
    const older = reg("milk", 1_000, 0, "a");
    const newer = reg("oat milk", 2_000, 0, "b");
    expect(mergeRegister(older, newer)).toBe(newer);
    expect(mergeRegister(newer, older)).toBe(newer);
  });

  it("uses the counter when wall times are equal", () => {
    const first = reg("milk", 1_000, 0, "a");
    const second = reg("oat milk", 1_000, 1, "a");
    expect(mergeRegister(first, second).value).toBe("oat milk");
    expect(mergeRegister(second, first).value).toBe("oat milk");
  });

  it("breaks a full wall+counter tie by node id, the same way on both sides", () => {
    const fromA = reg("from a", 1_000, 0, "a");
    const fromB = reg("from b", 1_000, 0, "b");
    expect(mergeRegister(fromA, fromB).value).toBe("from b");
    expect(mergeRegister(fromB, fromA).value).toBe("from b");
  });

  it("returns an equal register when merged with itself", () => {
    const only = reg("milk", 1_000, 0, "a");
    expect(mergeRegister(only, only)).toEqual(only);
  });
});
