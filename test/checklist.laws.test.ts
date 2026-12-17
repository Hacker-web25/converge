import { describe, expect, it } from "vitest";
import { mergeChecklists, type ChecklistState } from "../src/checklist";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick } from "./helpers/prng";

const SEEDS = 200;

/** Three states taken from one random history, so they genuinely overlap and diverge. */
function threeStates(seed: number): [ChecklistState, ChecklistState, ChecklistState] {
  const { snapshots } = simulateChecklist(seed, 60);
  const random = mulberry32(seed + 10_000);
  return [pick(random, snapshots), pick(random, snapshots), pick(random, snapshots)];
}

describe("mergeChecklists laws", () => {
  it(`is commutative, for ${SEEDS} random pairs`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const [a, b] = threeStates(seed);
      expect(mergeChecklists(a, b), `seed ${seed}`).toEqual(mergeChecklists(b, a));
    }
  });

  it(`is associative, for ${SEEDS} random triples`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const [a, b, c] = threeStates(seed);
      expect(mergeChecklists(mergeChecklists(a, b), c), `seed ${seed}`).toEqual(
        mergeChecklists(a, mergeChecklists(b, c)),
      );
    }
  });

  it(`is idempotent, for ${SEEDS} random states`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const [a, b] = threeStates(seed);
      expect(mergeChecklists(a, a), `seed ${seed}`).toEqual(a);
      // Receiving the same state twice is the same as receiving it once.
      expect(mergeChecklists(mergeChecklists(a, b), b), `seed ${seed}`).toEqual(
        mergeChecklists(a, b),
      );
    }
  });

  it(`every added item keeps its registers through a merge, for ${SEEDS} random pairs`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const [a, b] = threeStates(seed);
      const merged = mergeChecklists(a, b);
      for (const id of merged.items.adds.values()) {
        expect(merged.fields.has(id), `seed ${seed}: ${id}`).toBe(true);
      }
    }
  });

  it("the sampled states really differ from one another", () => {
    let differing = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      const [a, b] = threeStates(seed);
      const merged = mergeChecklists(a, b);
      if (merged.fields.size !== a.fields.size || merged.fields.size !== b.fields.size) differing++;
    }
    expect(differing).toBeGreaterThan(SEEDS / 3);
  });
});
