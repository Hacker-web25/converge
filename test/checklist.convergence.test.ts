import { describe, expect, it } from "vitest";
import { compareItemIds, emptyChecklist, listItems } from "../src/checklist";
import { settle, simulateChecklist } from "./helpers/checklist-sim";

const SEEDS = 200;

describe("checklist convergence under random histories", () => {
  it(`all replicas end up identical after syncing, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas } = simulateChecklist(seed);
      settle(replicas);

      const first = replicas[0]?.state ?? emptyChecklist();
      for (const other of replicas.slice(1)) {
        expect(other.state, `seed ${seed}: states diverged`).toEqual(first);
        expect(listItems(other.state), `seed ${seed}: visible lists diverged`).toEqual(
          listItems(first),
        );
      }
    }
  });

  it(`the final list is in creation order on every replica, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas } = simulateChecklist(seed);
      settle(replicas);
      for (const replica of replicas) {
        const ids = listItems(replica.state).map((item) => item.id);
        for (let i = 1; i < ids.length; i++) {
          const previous = ids[i - 1] as string;
          const current = ids[i] as string;
          expect(compareItemIds(previous, current), `seed ${seed}`).toBeLessThan(0);
        }
      }
    }
  });

  it("syncing in a different order gives the same final checklist", () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const forward = simulateChecklist(seed).replicas;
      const backward = simulateChecklist(seed).replicas;
      settle(forward);
      settle([...backward].reverse());
      expect(backward[0]?.state, `seed ${seed}`).toEqual(forward[0]?.state);
    }
  });

  it("the histories really exercise edits, ticks, removals and restores", () => {
    let withSurvivors = 0;
    let withHiddenItem = 0;
    let withTickedItem = 0;
    let withEditedText = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas, log } = simulateChecklist(seed);
      settle(replicas);
      const state = replicas[0]?.state ?? emptyChecklist();
      const visible = listItems(state);
      if (visible.length > 0) withSurvivors++;
      if (state.fields.size > visible.length) withHiddenItem++;
      if (visible.some((item) => item.done)) withTickedItem++;
      if ([...log.texts.values()].some((writes) => writes.length > 1)) withEditedText++;
    }
    expect(withSurvivors).toBeGreaterThan(SEEDS / 2);
    expect(withHiddenItem).toBeGreaterThan(SEEDS / 4);
    expect(withTickedItem).toBeGreaterThan(SEEDS / 4);
    expect(withEditedText).toBeGreaterThan(SEEDS / 2);
  });
});
