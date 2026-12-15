import { describe, expect, it } from "vitest";
import { mergeRegister, type LwwRegister } from "../src/lww";

/**
 * Every distinct (wall, counter, node) combination below is a different write,
 * so each register gets its own value. 2 x 2 x 2 = 8 registers.
 */
const registers: LwwRegister<string>[] = [];
for (const wall of [1_000, 2_000]) {
  for (const counter of [0, 1]) {
    for (const node of ["a", "b"]) {
      registers.push({ value: `${wall}/${counter}/${node}`, stamp: { wall, counter, node } });
    }
  }
}

describe("mergeRegister laws", () => {
  it("is commutative: merge(a, b) = merge(b, a)", () => {
    for (const a of registers) {
      for (const b of registers) {
        expect(mergeRegister(a, b)).toEqual(mergeRegister(b, a));
      }
    }
  });

  it("is associative: merge(merge(a, b), c) = merge(a, merge(b, c))", () => {
    for (const a of registers) {
      for (const b of registers) {
        for (const c of registers) {
          expect(mergeRegister(mergeRegister(a, b), c)).toEqual(
            mergeRegister(a, mergeRegister(b, c)),
          );
        }
      }
    }
  });

  it("is idempotent: merge(a, a) = a", () => {
    for (const a of registers) {
      expect(mergeRegister(a, a)).toEqual(a);
    }
  });

  it("is idempotent when a copy is merged again later: merge(merge(a, b), b) = merge(a, b)", () => {
    for (const a of registers) {
      for (const b of registers) {
        expect(mergeRegister(mergeRegister(a, b), b)).toEqual(mergeRegister(a, b));
      }
    }
  });
});
