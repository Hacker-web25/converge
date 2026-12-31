import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { frontierOf, mergeFrontiers, type Frontier } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { emptyRoster, isUnmanaged, mergeMemberships, sameMembership, unmanaged, type Membership } from "../src/roster";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const SLOW_TEST_MS = 60_000;
const MODES: TearMode[] = ["truncate", "overlay"];

const managed = (...names: string[]): Membership => ({ roster: new Set(names), joining: false });
const joining: Membership = { roster: emptyRoster(), joining: true };

function listWith(...texts: string[]): ChecklistState {
  const clock = new HybridClock("phone", () => 1_000);
  let state = emptyChecklist();
  for (const text of texts) state = addItem(state, clock, text).state;
  return state;
}

/** Everything that decides what a device may do holds in the loaded membership: it is the older one or the newer one, and never less. */
function expectOneOf(loaded: Membership, older: Membership, newer: Membership, label: string): void {
  expect(sameMembership(loaded, older) || sameMembership(loaded, newer), label).toBe(true);
  expect(sameMembership(mergeMemberships(loaded, older), loaded), `${label}: lost some of the older membership`).toBe(true);
}

/** A save of `newer` over copies that hold `olderText`, with copy `crashing` cut short after `keep` characters. */
function crashDuringSave(olderText: string, state: ChecklistState, frontier: Frontier, newer: Membership, crashing: number, keep: number, mode: TearMode) {
  const stores = [new TearingStore(olderText), new TearingStore(olderText)];
  stores[crashing]?.tearNextWrite(keep, mode);
  expect(() => saveChecklist(stores, state, frontier, newer)).toThrow(Crash);
  return stores;
}

describe.each([
  ["only the roster moves on, with the same list", managed("a"), managed("a", "b")],
  ["a device that was joining takes its roster", joining, managed("a", "b")],
  ["a device that is not managed takes its first roster", unmanaged(), managed("a")],
])("a crash while %s", (_name, older, newer) => {
  const state = listWith("milk", "eggs");
  const frontier = frontierOf(state);
  const olderText = encodeSaved(state, frontier, older);
  const length = encodeSaved(state, frontier, newer).length;

  it(
    "leaves either the older membership or the newer one, never less than the older, at every crash point",
    () => {
      let points = 0;
      for (const mode of MODES) {
        for (const crashing of [0, 1]) {
          for (let keep = 0; keep <= length; keep++) {
            const label = `${mode}, copy ${crashing}, ${keep} of ${length}`;
            const loaded = loadChecklist(crashDuringSave(olderText, state, frontier, newer, crashing, keep, mode));
            expectOneOf(loaded.membership, older, newer, label);
            expect(canonicalForm(loaded.state), label).toBe(canonicalForm(state));
            expect(["ok", "recovered"], label).toContain(loaded.outcome);
            points++;
          }
        }
      }
      expect(points).toBeGreaterThan(1_000);
    },
    SLOW_TEST_MS,
  );

  it("never leaves a device that was joining or had a roster looking as if it was not managed", () => {
    if (isUnmanaged(older)) return;
    for (const mode of MODES) {
      for (const crashing of [0, 1]) {
        for (let keep = 0; keep <= length; keep += 7) {
          const loaded = loadChecklist(crashDuringSave(olderText, state, frontier, newer, crashing, keep, mode));
          expect(isUnmanaged(loaded.membership), `${mode}, copy ${crashing}, ${keep}`).toBe(false);
        }
      }
    }
  });

  it("is finished by the next save, which writes the copy that is behind first and leaves both the same", () => {
    const stores = crashDuringSave(olderText, state, frontier, newer, 1, length, "truncate");
    // Copy 0 was written first and is whole; copy 1 was cut short just before the end, so it is damaged.
    const loaded = loadChecklist(stores);
    expect(sameMembership(loaded.membership, newer)).toBe(true);
    saveChecklist(stores, loaded.state, loaded.frontier, loaded.membership);
    expect(stores[0]?.read()).toBe(stores[1]?.read());
    expect(sameMembership(loadChecklist(stores).membership, newer)).toBe(true);
  });
});

describe("the first save of a device that is joining", () => {
  const state = emptyChecklist();
  const frontier = frontierOf(state);
  const length = encodeSaved(state, frontier, joining).length;

  it("leaves a device that is joining, or nothing that can be read, and never one that holds a roster or is not managed with something to show", () => {
    let nothingToRead = 0;
    for (const mode of MODES) {
      for (const crashing of [0, 1]) {
        for (let keep = 0; keep <= length; keep++) {
          const stores = [new TearingStore(), new TearingStore()];
          stores[crashing]?.tearNextWrite(keep, mode);
          expect(() => saveChecklist(stores, state, frontier, joining)).toThrow(Crash);
          const loaded = loadChecklist(stores);
          if (loaded.outcome === "unreadable" || loaded.outcome === "fresh") {
            nothingToRead++;
            expect(loaded.state.fields.size).toBe(0);
          } else {
            expect(loaded.membership.joining, `${mode}, copy ${crashing}, ${keep}`).toBe(true);
          }
        }
      }
    }
    // A crash in the very first save can leave nothing to read, as it can for any device: there was nothing to lose yet.
    expect(nothingToRead).toBeGreaterThan(0);
  });
});

const NAMES = ["a", "b", "c", "d", "e", "f", "g"];

interface Walk {
  readonly crashes: number;
  /** Times a restart came back with a membership that lost some of the one the device held before the save that crashed. */
  readonly regressions: number;
  readonly unreadable: number;
  readonly rosterCrashes: number;
}

/**
 * One device that saves again and again, adding items and names to its roster, with a crash in about half of the
 * saves. After a crash it starts again from what it can read, as a device does, and goes on from there.
 */
function walk(seed: number): Walk {
  const random = mulberry32(seed * 17 + 9);
  const copies = [new TearingStore(), new TearingStore()];
  const clock = new HybridClock("phone", () => 1_000 + seed);
  let state = emptyChecklist();
  let frontier: Frontier = frontierOf(state);
  let held: Membership = random() < 0.5 ? joining : unmanaged();
  saveChecklist(copies, state, frontier, held);
  let crashes = 0;
  let regressions = 0;
  let unreadable = 0;
  let rosterCrashes = 0;
  for (let step = 0; step < 40; step++) {
    let nextState = state;
    let next = held;
    const roll = random();
    if (roll < 0.4) {
      nextState = addItem(state, clock, `item ${step}`).state;
    } else if (roll < 0.85) {
      next = { roster: new Set([...held.roster, pick(random, NAMES)]), joining: false };
    }
    const nextFrontier = mergeFrontiers(frontier, frontierOf(nextState));
    if (random() < 0.5) {
      const length = encodeSaved(nextState, nextFrontier, next).length;
      pick(random, copies).tearNextWrite(randomInt(random, length + 1), pick(random, MODES));
    }
    try {
      saveChecklist(copies, nextState, nextFrontier, next);
      state = nextState;
      frontier = nextFrontier;
      held = next;
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      crashes++;
      if (next !== held) rosterCrashes++;
      const loaded = loadChecklist(copies);
      if (loaded.outcome === "unreadable") {
        unreadable++;
        break;
      }
      if (!sameMembership(mergeMemberships(loaded.membership, held), loaded.membership)) regressions++;
      // The device starts again from what it could read.
      state = loaded.state;
      frontier = loaded.frontier;
      held = loaded.membership;
    }
    for (const copy of copies) copy.disarm();
  }
  return { crashes, regressions, unreadable, rosterCrashes };
}

describe("crashes that follow each other while the roster grows", () => {
  it(
    "never lose any of the membership the device held, and always leave something to read, over 200 histories",
    () => {
      let crashes = 0;
      let rosterCrashes = 0;
      for (let seed = 0; seed < 200; seed++) {
        const result = walk(seed);
        expect(result.regressions, `seed ${seed}`).toBe(0);
        expect(result.unreadable, `seed ${seed}`).toBe(0);
        crashes += result.crashes;
        rosterCrashes += result.rosterCrashes;
      }
      expect(crashes).toBeGreaterThan(1_000);
      expect(rosterCrashes).toBeGreaterThan(300);
    },
    SLOW_TEST_MS,
  );
});
