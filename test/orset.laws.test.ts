import { describe, expect, it } from "vitest";
import { mergeOrSets, type OrSetState } from "../src/orset";
import { mulberry32 } from "./helpers/prng";

const ELEMENTS = ["milk", "eggs", "bread", "rice"];
const TAG_COUNT = 10;

/**
 * A random but valid state. Every tag always names the same element (a tag is
 * one specific add), and a replica can only remove tags it has seen.
 */
function randomState(random: () => number): OrSetState {
  const adds = new Map<string, string>();
  const removed = new Set<string>();
  for (let i = 0; i < TAG_COUNT; i++) {
    if (random() < 0.5) {
      const tag = `tag-${i}`;
      adds.set(tag, ELEMENTS[i % ELEMENTS.length] as string);
      if (random() < 0.4) removed.add(tag);
    }
  }
  return { adds, removed };
}

const SEEDS = 300;

describe("mergeOrSets laws", () => {
  it(`is commutative, for ${SEEDS} random pairs`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const random = mulberry32(seed);
      const a = randomState(random);
      const b = randomState(random);
      expect(mergeOrSets(a, b), `seed ${seed}`).toEqual(mergeOrSets(b, a));
    }
  });

  it(`is associative, for ${SEEDS} random triples`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const random = mulberry32(seed);
      const a = randomState(random);
      const b = randomState(random);
      const c = randomState(random);
      expect(mergeOrSets(mergeOrSets(a, b), c), `seed ${seed}`).toEqual(
        mergeOrSets(a, mergeOrSets(b, c)),
      );
    }
  });

  it(`is idempotent, for ${SEEDS} random states`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const random = mulberry32(seed);
      const a = randomState(random);
      const b = randomState(random);
      expect(mergeOrSets(a, a), `seed ${seed}`).toEqual(a);
      // Receiving the same state twice is the same as receiving it once.
      expect(mergeOrSets(mergeOrSets(a, b), b), `seed ${seed}`).toEqual(mergeOrSets(a, b));
    }
  });

  it(`never ends up with a removal for a tag it has no add for, for ${SEEDS} random pairs`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const random = mulberry32(seed);
      const merged = mergeOrSets(randomState(random), randomState(random));
      for (const tag of merged.removed) {
        expect(merged.adds.has(tag), `seed ${seed}: ${tag}`).toBe(true);
      }
    }
  });
});
