import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import {
  ChecklistReplica,
  newLog,
  recordChange,
} from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";

describe("recordChange", () => {
  it("records nothing when nothing changed", () => {
    const replica = new ChecklistReplica(new HybridClock("a", () => 1_000));
    replica.add("milk");
    const log = newLog();
    recordChange(log, replica.state, replica.state);
    expect(log.adds.size).toBe(0);
    expect(log.covered.size).toBe(0);
    expect(log.texts.size).toBe(0);
    expect(log.dones.size).toBe(0);
  });

  it("rebuilds the replica's own log from state differences, over 100 random histories", () => {
    for (let seed = 0; seed < 100; seed++) {
      const random = mulberry32(seed);
      let wall = 1_000;
      const ownLog = newLog();
      const replica = new ChecklistReplica(new HybridClock("a", () => wall), ownLog);
      const rebuilt = newLog();

      for (let step = 0; step < 60; step++) {
        wall += randomInt(random, 5);
        const before = replica.state;
        const visible = replica.visibleIds();
        const hidden = replica.hiddenIds();
        const roll = random();
        if (roll < 0.3 || (visible.length === 0 && hidden.length === 0)) {
          replica.add(`item ${step}`);
        } else if (roll < 0.5 && visible.length > 0) {
          replica.editText(pick(random, visible), `text ${step}`);
        } else if (roll < 0.7 && visible.length > 0) {
          replica.setDone(pick(random, visible), random() < 0.5);
        } else if (roll < 0.85 && visible.length > 0) {
          replica.remove(pick(random, visible));
        } else if (hidden.length > 0) {
          replica.restore(pick(random, hidden));
        } else {
          replica.add(`item ${step}`);
        }
        recordChange(rebuilt, before, replica.state);
      }

      expect(rebuilt.adds, `seed ${seed}: adds`).toEqual(ownLog.adds);
      expect(rebuilt.covered, `seed ${seed}: covered`).toEqual(ownLog.covered);
      expect(rebuilt.texts, `seed ${seed}: texts`).toEqual(ownLog.texts);
      expect(rebuilt.dones, `seed ${seed}: dones`).toEqual(ownLog.dones);
    }
  });
});
