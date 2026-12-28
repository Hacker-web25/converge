import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  mergeChecklists,
  removeItem,
  setDone,
  setText,
  type ChecklistState,
} from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { frontierOf } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import type { Store } from "../src/store";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const SLOW_TEST_MS = 60_000;

/** The document `saveChecklist` writes for a device that holds no more than its checklist. */
function savedText(state: ChecklistState): string {
  return encodeSaved(state, frontierOf(state));
}
const MODES: TearMode[] = ["truncate", "overlay"];

/** An older checklist and the newer one that follows it: every edit only ever adds to what was there. */
interface Step {
  readonly label: string;
  readonly older: ChecklistState;
  readonly newer: ChecklistState;
}

function handBuiltSteps(): Step[] {
  const phone = new HybridClock("phone", () => 10_000);
  const milk = addItem(emptyChecklist(), phone, "milk");
  const eggs = addItem(milk.state, phone, "eggs 🥚");
  const edited = setDone(setText(eggs.state, phone, milk.id, "oat milk"), phone, eggs.id, true);
  const removed = removeItem(edited, milk.id);
  return [
    { label: "add an item", older: milk.state, newer: eggs.state },
    { label: "edit two fields", older: eggs.state, newer: edited },
    { label: "remove an item", older: edited, newer: removed },
  ];
}

function simulatedSteps(count: number): Step[] {
  const steps: Step[] = [];
  for (let seed = 0; steps.length < count; seed++) {
    const { snapshots } = simulateChecklist(seed, 20);
    const random = mulberry32(seed + 1);
    const older = pick(random, snapshots);
    const newer = mergeChecklists(older, pick(random, snapshots));
    // Keep the documents small so that every crash point can be tried.
    if (canonicalForm(older) !== canonicalForm(newer) && savedText(newer).length < 3_000) {
      steps.push({ label: `random history ${seed}`, older, newer });
    }
  }
  return steps;
}

/** Save `newer` over copies holding `older`, with copy `crashing` torn after `keep` characters. */
function crashDuringSave(step: Step, copies: number, crashing: number, keep: number, mode: TearMode) {
  const olderText = savedText(step.older);
  const stores = Array.from({ length: copies }, () => new TearingStore(olderText));
  stores[crashing]?.tearNextWrite(keep, mode);
  expect(() => saveChecklist(stores, step.newer)).toThrow(Crash);
  return stores;
}

describe("crash in the middle of saving, with two copies", () => {
  const steps = [...handBuiltSteps(), ...simulatedSteps(5)];

  it(
    "always leaves either the older or the newer checklist, never damage and never a loss",
    () => {
      let crashPoints = 0;
      for (const step of steps) {
        const older = canonicalForm(step.older);
        const newer = canonicalForm(step.newer);
        const length = savedText(step.newer).length;
        for (const mode of MODES) {
          for (const crashing of [0, 1]) {
            // Every length from nothing written to everything written.
            for (let keep = 0; keep <= length; keep++) {
              const label = `${step.label}, ${mode}, copy ${crashing}, ${keep} of ${length} characters`;
              const result = loadChecklist(crashDuringSave(step, 2, crashing, keep, mode));
              const got = canonicalForm(result.state);
              expect(got === older || got === newer, label).toBe(true);
              // The other copy was complete, so the checklist is always readable.
              expect(["ok", "recovered"], label).toContain(result.outcome);
              crashPoints++;
            }
          }
        }
      }
      expect(crashPoints).toBeGreaterThan(10_000);
    },
    SLOW_TEST_MS,
  );

  it("loads the newer checklist once the first copy is fully written", () => {
    for (const step of handBuiltSteps()) {
      const length = savedText(step.newer).length;
      const stores = crashDuringSave(step, 2, 0, length, "truncate");
      expect(canonicalForm(loadChecklist(stores).state), step.label).toBe(canonicalForm(step.newer));
    }
  });

  it("loads the older checklist when the first copy is torn, because the second was never touched", () => {
    for (const step of handBuiltSteps()) {
      const stores = crashDuringSave(step, 2, 0, 10, "truncate");
      const result = loadChecklist(stores);
      expect(result.outcome, step.label).toBe("recovered");
      expect(canonicalForm(result.state), step.label).toBe(canonicalForm(step.older));
    }
  });

  it("repairs the damaged copy the next time the checklist is saved", () => {
    for (const step of handBuiltSteps()) {
      const stores = crashDuringSave(step, 2, 1, 25, "overlay");
      const loaded = loadChecklist(stores);
      saveChecklist(stores, loaded.state);
      const after = loadChecklist(stores);
      expect(after.outcome, step.label).toBe("ok");
      expect(canonicalForm(after.state), step.label).toBe(canonicalForm(loaded.state));
    }
  });

  it("holds for three copies as well, whichever one is being written", () => {
    for (const step of handBuiltSteps()) {
      const older = canonicalForm(step.older);
      const newer = canonicalForm(step.newer);
      const length = savedText(step.newer).length;
      for (const crashing of [0, 1, 2]) {
        for (let keep = 0; keep <= length; keep += 5) {
          const result = loadChecklist(crashDuringSave(step, 3, crashing, keep, "truncate"));
          const got = canonicalForm(result.state);
          expect(got === older || got === newer, `${step.label}, copy ${crashing}, ${keep}`).toBe(true);
        }
      }
    }
  });
});

describe("crash in the middle of saving, with a single copy", () => {
  // The contrast: the same crashes with one copy. This is why there are two.
  function lostAndPoints(mode: TearMode): { lost: number; points: number; characters: number } {
    let lost = 0;
    let points = 0;
    let characters = 0;
    for (const step of handBuiltSteps()) {
      const older = canonicalForm(step.older);
      const newer = canonicalForm(step.newer);
      const length = savedText(step.newer).length;
      characters += length;
      for (let keep = 0; keep <= length; keep++) {
        const got = canonicalForm(loadChecklist(crashDuringSave(step, 1, 0, keep, mode)).state);
        points++;
        if (got !== older && got !== newer) lost++;
      }
    }
    return { lost, points, characters };
  }

  it("loses the whole checklist at every crash point but the last when the write truncates", () => {
    const { lost, points, characters } = lostAndPoints("truncate");
    // Every length short of the full document leaves a cut-off file. Only the
    // crash after the last character leaves something readable.
    expect(lost).toBe(characters);
    expect(lost / points).toBeGreaterThan(0.99);
  });

  it("loses it from the first character that differs when the write overwrites in place", () => {
    // Until the new text differs from the old, an overwrite changes nothing, so
    // those crashes lose nothing. After that the file is half old, half new.
    const { lost, points } = lostAndPoints("overlay");
    expect(lost / points).toBeGreaterThan(0.5);
    expect(lost).toBeLessThan(points);
  });

  it("reports the loss as unreadable rather than pretending the list was empty", () => {
    const [step] = handBuiltSteps();
    if (!step) throw new Error("no steps");
    const result = loadChecklist(crashDuringSave(step, 1, 0, 30, "truncate"));
    expect(result.outcome).toBe("unreadable");
  });
});

describe("crash in the middle of the very first save", () => {
  it("leaves either nothing or the new checklist, though a torn copy reads as damage", () => {
    const [step] = handBuiltSteps();
    if (!step) throw new Error("no steps");
    const empty = canonicalForm(emptyChecklist());
    const newer = canonicalForm(step.newer);
    const length = savedText(step.newer).length;
    for (let keep = 0; keep <= length; keep++) {
      const stores = [new TearingStore(), new TearingStore()];
      stores[0]?.tearNextWrite(keep, "truncate");
      expect(() => saveChecklist(stores, step.newer)).toThrow(Crash);
      const got = canonicalForm(loadChecklist(stores).state);
      expect(got === empty || got === newer, `${keep} of ${length}`).toBe(true);
    }
  });
});

/** Something that saves a checklist to every copy. */
type Saver = (copies: readonly Store[], state: ChecklistState) => void;

/** The first way to save: the same order every time. A crash always lands on the first copy first. */
const inGivenOrder: Saver = (copies, state) => {
  const text = savedText(state);
  for (const copy of copies) copy.write(text);
};

/** The second: damaged or missing copies first, so a copy that is already bad is replaced before a good one is touched. */
const damagedFirst: Saver = (copies, state) => {
  const text = savedText(state);
  const readable = (copy: Store) => {
    const stored = copy.read();
    return stored !== undefined && decodeChecklist(stored).ok;
  };
  for (const copy of [...copies.filter((c) => !readable(c)), ...copies.filter(readable)]) copy.write(text);
};

/** A series of checklists in which each one holds everything the one before it did. */
function growingChain(seed: number, steps: number): ChecklistState[] {
  const chain: ChecklistState[] = [];
  let sofar = emptyChecklist();
  for (const snapshot of simulateChecklist(seed, steps).snapshots) {
    sofar = mergeChecklists(sofar, snapshot);
    const last = chain.at(-1);
    if (!last || canonicalForm(last) !== canonicalForm(sofar)) chain.push(sofar);
  }
  return chain;
}

interface Walk {
  readonly crashes: number;
  /** Times a restart came back with less than the device held before the save that crashed. */
  readonly regressions: number;
  /** Times nothing at all could be read back. */
  readonly unreadable: number;
}

/**
 * One device saving a growing checklist again and again, with a crash in the
 * middle of about half of the saves. After a crash it restarts from whatever
 * it can read, and nothing repairs the damage before the next save.
 */
function walk(save: Saver, seed: number): Walk {
  const random = mulberry32(seed * 7 + 3);
  const chain = growingChain(seed, 40);
  const copies = [new TearingStore(), new TearingStore()];
  saveChecklist(copies, chain[0] as ChecklistState); // one good save to start from
  let held = chain[0] as ChecklistState;
  let crashes = 0;
  let regressions = 0;
  let unreadable = 0;

  for (const next of chain.slice(1)) {
    if (random() < 0.5) {
      const length = savedText(next).length;
      pick(random, copies).tearNextWrite(randomInt(random, length + 1), pick(random, MODES));
    }
    try {
      save(copies, next);
      held = next;
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      crashes++;
      const loaded = loadChecklist(copies);
      if (loaded.outcome === "unreadable") {
        unreadable++;
        break;
      }
      if (canonicalForm(mergeChecklists(loaded.state, held)) !== canonicalForm(loaded.state)) regressions++;
      held = loaded.state;
    }
    for (const copy of copies) copy.disarm();
  }
  return { crashes, regressions, unreadable };
}

describe("crashes that follow each other, with nothing repairing the damage in between", () => {
  const SEEDS = 300;
  const totals = (save: Saver) => {
    const sum = { crashes: 0, regressions: 0, unreadable: 0 };
    for (let seed = 0; seed < SEEDS; seed++) {
      const result = walk(save, seed);
      sum.crashes += result.crashes;
      sum.regressions += result.regressions;
      sum.unreadable += result.unreadable;
    }
    return sum;
  };

  it(
    "never loses anything the device held, and always has something to read, with the real save",
    () => {
      const result = totals(saveChecklist);
      expect(result.crashes).toBeGreaterThan(1_000);
      expect(result.regressions).toBe(0);
      expect(result.unreadable).toBe(0);
    },
    SLOW_TEST_MS,
  );

  it(
    "does lose data when the copies are always written in the same order",
    () => {
      const result = totals(inGivenOrder);
      expect(result.unreadable).toBeGreaterThan(0); // both copies damaged
    },
    SLOW_TEST_MS,
  );

  it(
    "still loses data when only the damaged copies go first, because a copy can be readable but old",
    () => {
      const result = totals(damagedFirst);
      expect(result.unreadable).toBe(0); // there is always something readable...
      expect(result.regressions).toBeGreaterThan(0); // ...but it can be older than what the device held
    },
    SLOW_TEST_MS,
  );
});
