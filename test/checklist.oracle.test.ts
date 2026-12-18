import { describe, expect, it } from "vitest";
import { emptyChecklist, listItems } from "../src/checklist";
import { settle, simulateChecklist } from "./helpers/checklist-sim";
import { expectedItems, newestValue } from "./helpers/checklist-model";

const SEEDS = 200;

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
