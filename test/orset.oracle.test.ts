import { describe, expect, it } from "vitest";
import { elements } from "../src/orset";
import { settle, simulateOrSet, type OpLog } from "./helpers/orset-sim";

const SEEDS = 200;

/**
 * What the set should contain once everyone has synced, worked out from the
 * log alone: an element is present if some add of it was never covered by a
 * removal. This does not call the merge code, so it can catch a wrong merge.
 */
function expectedElements(log: OpLog): string[] {
  const present = new Set<string>();
  for (const [tag, element] of log.adds) {
    if (!log.covered.has(tag)) present.add(element);
  }
  return [...present].sort();
}

describe("OR-Set against an independent model", () => {
  it(`the synced set matches the model for ${SEEDS} seeded histories`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas, log } = simulateOrSet(seed);
      settle(replicas);
      const expected = expectedElements(log);
      for (const replica of replicas) {
        expect(elements(replica.state), `seed ${seed}`).toEqual(expected);
      }
    }
  });

  it("the model itself behaves as expected on a tiny hand-made log", () => {
    const log: OpLog = {
      adds: new Map([
        ["t1", "milk"],
        ["t2", "milk"],
        ["t3", "eggs"],
      ]),
      covered: new Set(["t1", "t3"]),
    };
    // "milk" still has t2, "eggs" lost its only add.
    expect(expectedElements(log)).toEqual(["milk"]);
  });
});
