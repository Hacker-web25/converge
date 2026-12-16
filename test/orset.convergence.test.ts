import { describe, expect, it } from "vitest";
import { elements, emptyOrSet } from "../src/orset";
import { settle, simulateOrSet } from "./helpers/orset-sim";

const SEEDS = 200;

describe("OR-Set convergence under random histories", () => {
  it(`all replicas end up identical after syncing, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas } = simulateOrSet(seed);
      settle(replicas);

      const first = replicas[0]?.state ?? emptyOrSet();
      for (const other of replicas.slice(1)) {
        expect(other.state, `seed ${seed}: states diverged`).toEqual(first);
        expect(elements(other.state), `seed ${seed}: visible items diverged`).toEqual(
          elements(first),
        );
      }
    }
  });

  it("the histories really exercise adds, removals and surviving items", () => {
    let withSurvivors = 0;
    let withRemovals = 0;
    let withBoth = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas } = simulateOrSet(seed);
      settle(replicas);
      const state = replicas[0]?.state ?? emptyOrSet();
      const survivors = elements(state).length > 0;
      const removals = state.removed.size > 0;
      if (survivors) withSurvivors++;
      if (removals) withRemovals++;
      if (survivors && removals) withBoth++;
    }
    expect(withSurvivors).toBeGreaterThan(SEEDS / 2);
    expect(withRemovals).toBeGreaterThan(SEEDS / 2);
    expect(withBoth).toBeGreaterThan(SEEDS / 4);
  });
});
