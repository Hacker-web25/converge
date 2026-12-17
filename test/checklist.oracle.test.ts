import { describe, expect, it } from "vitest";
import { emptyChecklist, listItems } from "../src/checklist";
import type { Hlc } from "../src/hlc";
import {
  settle,
  simulateChecklist,
  type ChecklistLog,
  type WriteRecord,
} from "./helpers/checklist-sim";

const SEEDS = 200;

/** Is stamp `a` newer than stamp `b`? Written out here on purpose, apart from the library. */
function newer(a: Hlc, b: Hlc): boolean {
  if (a.wall !== b.wall) return a.wall > b.wall;
  if (a.counter !== b.counter) return a.counter > b.counter;
  return a.node > b.node;
}

/** The value of the newest write in a log, or undefined if there were none. */
function newestValue<T>(writes: readonly WriteRecord<T>[] | undefined): T | undefined {
  let best: WriteRecord<T> | undefined;
  for (const write of writes ?? []) {
    if (!best || newer(write.stamp, best.stamp)) best = write;
  }
  return best?.value;
}

/**
 * What the final checklist must contain, worked out from the log alone:
 * an item is present if some add of it was never covered by a removal, and
 * each field holds the newest write ever made to it.
 */
function expectedItems(log: ChecklistLog) {
  const present = new Set<string>();
  for (const [tag, id] of log.adds) {
    if (!log.covered.has(tag)) present.add(id);
  }
  return [...present]
    .sort()
    .map((id) => ({
      id,
      text: newestValue(log.texts.get(id)),
      done: newestValue(log.dones.get(id)),
    }));
}

describe("checklist against an independent model", () => {
  it(`the settled list matches the model built from the operation log, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas, log } = simulateChecklist(seed);
      settle(replicas);
      const state = replicas[0]?.state ?? emptyChecklist();
      const actual = listItems(state)
        .map((item) => ({ id: item.id, text: item.text, done: item.done }))
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      expect(actual, `seed ${seed}`).toEqual(expectedItems(log));
    }
  });

  it(`removed items also keep the newest value of every field, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas, log } = simulateChecklist(seed);
      settle(replicas);
      const state = replicas[0]?.state ?? emptyChecklist();
      for (const [id, fields] of state.fields) {
        expect(fields.text.value, `seed ${seed}: text of ${id}`).toBe(newestValue(log.texts.get(id)));
        expect(fields.done.value, `seed ${seed}: done of ${id}`).toBe(newestValue(log.dones.get(id)));
      }
    }
  });

  it("every item that was ever added is known to every replica after syncing", () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas, log } = simulateChecklist(seed);
      settle(replicas);
      const everAdded = new Set(log.adds.values());
      for (const replica of replicas) {
        expect(new Set(replica.state.fields.keys()), `seed ${seed}`).toEqual(everAdded);
      }
    }
  });
});
