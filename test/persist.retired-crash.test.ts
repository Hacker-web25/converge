import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { frontierOf, mergeFrontiers, type Frontier } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { mergeMemberships, retiredOf, sameMembership, type Membership } from "../src/roster";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const SLOW_TEST_MS = 60_000;
const MODES: TearMode[] = ["truncate", "overlay"];

/** A membership of a roster with some of its devices retired. */
function retiring(names: string[], retired: string[]): Membership {
  return { roster: new Set(names), joining: false, ...(retired.length === 0 ? {} : { retired: new Set(retired) }) };
}

function listWith(...texts: string[]): ChecklistState {
  const clock = new HybridClock("phone", () => 1_000);
  let state = emptyChecklist();
  for (const text of texts) state = addItem(state, clock, text).state;
  return state;
}

/** What a device may do holds in the loaded membership: it is the older one or the newer one, and never less than the older, retirements included. */
function expectOneOf(loaded: Membership, older: Membership, newer: Membership, label: string): void {
  expect(sameMembership(loaded, older) || sameMembership(loaded, newer), label).toBe(true);
  expect(sameMembership(mergeMemberships(loaded, older), loaded), `${label}: lost some of the older membership`).toBe(true);
  for (const device of retiredOf(older)) expect(retiredOf(loaded).has(device), `${label}: ${device} counts again`).toBe(true);
}

/** A save of `newer` over copies that hold `olderText`, with copy `crashing` cut short after `keep` characters. */
function crashDuringSave(olderText: string, state: ChecklistState, frontier: Frontier, newer: Membership, crashing: number, keep: number, mode: TearMode) {
  const stores = [new TearingStore(olderText), new TearingStore(olderText)];
  stores[crashing]?.tearNextWrite(keep, mode);
  expect(() => saveChecklist(stores, state, frontier, newer)).toThrow(Crash);
  return stores;
}

describe.each([
  ["a device retires its first device", retiring(["a", "b", "c"], []), retiring(["a", "b", "c"], ["c"])],
  ["a device retires a second device", retiring(["a", "b", "c"], ["c"]), retiring(["a", "b", "c"], ["b", "c"])],
  ["a device retires one and admits another at the same time", retiring(["a", "b", "c"], ["c"]), retiring(["a", "b", "c", "d"], ["b", "c"])],
])("a crash while %s", (_name, older, newer) => {
  const state = listWith("milk", "eggs");
  const frontier = frontierOf(state);
  const olderText = encodeSaved(state, frontier, older);
  const length = encodeSaved(state, frontier, newer).length;

  it(
    "leaves either the older membership or the newer one, with every device the older one retired still retired, at every crash point",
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

  it("is finished by the next save, which writes the copy that is behind first and leaves both the same", () => {
    const stores = crashDuringSave(olderText, state, frontier, newer, 1, length, "truncate");
    const loaded = loadChecklist(stores);
    expect(sameMembership(loaded.membership, newer)).toBe(true);
    saveChecklist(stores, loaded.state, loaded.frontier, loaded.membership);
    expect(stores[0]?.read()).toBe(stores[1]?.read());
    expect(sameMembership(loadChecklist(stores).membership, newer)).toBe(true);
  });
});

const NAMES = ["a", "b", "c", "d", "e", "f", "g"];

interface Walk {
  readonly crashes: number;
  /** Times a restart came back with a membership that lost some of the one the device held, a retirement among it. */
  readonly regressions: number;
  readonly unreadable: number;
  readonly retiringCrashes: number;
}

/**
 * One device that saves again and again, adding items, names and retirements, with a crash in about half of the
 * saves. After a crash it starts again from what it can read, as a device does, and goes on from there.
 */
function walk(seed: number): Walk {
  const random = mulberry32(seed * 19 + 5);
  const copies = [new TearingStore(), new TearingStore()];
  const clock = new HybridClock("phone", () => 1_000 + seed);
  let state = emptyChecklist();
  let frontier: Frontier = frontierOf(state);
  let held: Membership = retiring(["a"], []);
  saveChecklist(copies, state, frontier, held);
  let crashes = 0;
  let regressions = 0;
  let unreadable = 0;
  let retiringCrashes = 0;
  for (let step = 0; step < 40; step++) {
    let nextState = state;
    let next = held;
    const roll = random();
    if (roll < 0.3) {
      nextState = addItem(state, clock, `item ${step}`).state;
    } else if (roll < 0.6) {
      next = retiring([...held.roster, pick(random, NAMES)], [...retiredOf(held)]);
    } else if (roll < 0.9) {
      const counting = [...held.roster].filter((name) => !retiredOf(held).has(name));
      // A device keeps at least one device counting, as `Peer.retire` does.
      if (counting.length > 1) next = retiring([...held.roster], [...retiredOf(held), pick(random, counting)]);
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
      if (retiredOf(next).size > retiredOf(held).size) retiringCrashes++;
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
  return { crashes, regressions, unreadable, retiringCrashes };
}

describe("crashes that follow each other while devices are retired", () => {
  it(
    "never lose a retirement the device held, and always leave something to read, over 200 histories",
    () => {
      let crashes = 0;
      let retiringCrashes = 0;
      for (let seed = 0; seed < 200; seed++) {
        const result = walk(seed);
        expect(result.regressions, `seed ${seed}`).toBe(0);
        expect(result.unreadable, `seed ${seed}`).toBe(0);
        crashes += result.crashes;
        retiringCrashes += result.retiringCrashes;
      }
      expect(crashes).toBeGreaterThan(1_000);
      expect(retiringCrashes).toBeGreaterThan(250);
    },
    SLOW_TEST_MS,
  );
});
