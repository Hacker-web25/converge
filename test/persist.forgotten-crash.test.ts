import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, removeItem, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { emptyForgotten, mergeForgotten, sameForgotten, type Forgotten } from "../src/forgotten";
import { frontierOf, mergeFrontiers, type Frontier } from "../src/frontier";
import { loadChecklist, saveChecklist } from "../src/persist";
import { clearTombstones } from "../src/tombstones";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const SLOW_TEST_MS = 60_000;
const MODES: TearMode[] = ["truncate", "overlay"];

/** A list with milk, eggs and bread added, and the first two removed, and the tags of the two removals. */
function listWithTwoRemoved() {
  const clock = new HybridClock("phone", () => 1_000);
  let list = emptyChecklist();
  const ids = ["milk", "eggs", "bread"].map((text) => {
    const added = addItem(list, clock, text);
    list = added.state;
    return added.id;
  });
  list = removeItem(removeItem(list, ids[0] as string), ids[1] as string);
  return { list, removed: [...list.items.removed].sort() };
}

/** A save of `newer` over copies that hold `older`, with copy `crashing` cut short after `keep` characters. */
function crashDuringSave(older: string, newer: { state: ChecklistState; forgotten: Forgotten }, crashing: number, keep: number, mode: TearMode) {
  const stores = [new TearingStore(older), new TearingStore(older)];
  stores[crashing]?.tearNextWrite(keep, mode);
  expect(() => saveChecklist(stores, newer.state, frontierOf(newer.state), undefined, newer.forgotten)).toThrow(Crash);
  return stores;
}

/** True when a list holds nothing about the tag: no add and no removal. */
const gone = (list: ChecklistState, tag: string): boolean => !list.items.adds.has(tag) && !list.items.removed.has(tag);

describe("a crash while a device forgets a removal", () => {
  const { list, removed } = listWithTwoRemoved();
  const [first, second] = removed as [string, string];
  const sets = (...tags: string[]): Forgotten => new Set(tags);
  const scenarios = [
    {
      name: "the first removal",
      older: { state: list, forgotten: emptyForgotten() },
      newer: { state: clearTombstones(list, [first]), forgotten: sets(first) },
    },
    {
      name: "a second removal, after a first",
      older: { state: clearTombstones(list, [first]), forgotten: sets(first) },
      newer: { state: clearTombstones(list, [first, second]), forgotten: sets(first, second) },
    },
    {
      name: "both removals at once",
      older: { state: list, forgotten: emptyForgotten() },
      newer: { state: clearTombstones(list, [first, second]), forgotten: sets(first, second) },
    },
  ];

  describe.each(scenarios)("$name", ({ older, newer }) => {
    const olderText = encodeSaved(older.state, frontierOf(older.state), undefined, older.forgotten);
    const length = encodeSaved(newer.state, frontierOf(newer.state), undefined, newer.forgotten).length;

    it(
      "leaves the older list with the older tags, or the newer list with the newer tags, and never a list that forgot without the tags, at every crash point",
      () => {
        let points = 0;
        for (const mode of MODES) {
          for (const crashing of [0, 1]) {
            for (let keep = 0; keep <= length; keep++) {
              const label = `${mode}, copy ${crashing}, ${keep} of ${length}`;
              const loaded = loadChecklist(crashDuringSave(olderText, newer, crashing, keep, mode));
              expect(["ok", "recovered"], label).toContain(loaded.outcome);
              const asOlder = canonicalForm(loaded.state) === canonicalForm(older.state);
              const asNewer = canonicalForm(loaded.state) === canonicalForm(newer.state);
              expect(asOlder || asNewer, `${label}: a list that is neither`).toBe(true);
              // The tags the device held before are never lost, and what it holds is the older tags or the newer ones.
              expect(sameForgotten(mergeForgotten(loaded.forgotten, older.forgotten), loaded.forgotten), `${label}: lost a tag`).toBe(true);
              expect(
                sameForgotten(loaded.forgotten, older.forgotten) || sameForgotten(loaded.forgotten, newer.forgotten),
                `${label}: tags that are neither`,
              ).toBe(true);
              // The whole point: nothing is gone from the list unless the memory of it is in the same copy.
              for (const tag of removed) {
                if (gone(loaded.state, tag)) expect(loaded.forgotten.has(tag), `${label}: ${tag} forgotten and not remembered`).toBe(true);
              }
              points++;
            }
          }
        }
        expect(points).toBeGreaterThan(1_500);
      },
      SLOW_TEST_MS,
    );

    it("is finished by the next save, which writes the copy that is behind first and leaves both the same", () => {
      const stores = crashDuringSave(olderText, newer, 1, length, "truncate");
      const loaded = loadChecklist(stores);
      saveChecklist(stores, loaded.state, loaded.frontier, loaded.membership, loaded.forgotten);
      expect(stores[0]?.read()).toBe(stores[1]?.read());
      expect(loadChecklist(stores).outcome).toBe("ok");
    });
  });
});

interface Walk {
  readonly crashes: number;
  readonly forgettingCrashes: number;
  readonly unforgotten: number;
  readonly unreadable: number;
}

/**
 * One device that saves again and again: it adds items, removes them and forgets removals, with a crash in about half
 * of the saves. After a crash it starts again from what it can read, as a device does, and goes on from there. It never
 * has to let go of a tag, so everything it forgot can be checked against its memory.
 *
 * What a restart may not do is leave a removal gone from the list with no memory of it. It may bring a removal back
 * into the list, and the tags with it: a crash between the two copies leaves one that has forgotten and one that has not,
 * and the list the device starts from is the two of them joined, with the removal in it, which is harmless and is forgotten
 * again. Then the memory need not hold the tag, because the list does.
 */
function walk(seed: number): Walk {
  const random = mulberry32(seed * 23 + 11);
  const copies = [new TearingStore(), new TearingStore()];
  const clock = new HybridClock("phone", () => 1_000 + seed);
  let state = emptyChecklist();
  let frontier: Frontier = frontierOf(state);
  let forgotten = emptyForgotten();
  saveChecklist(copies, state, frontier, undefined, forgotten);
  const everForgot = new Set<string>();
  let crashes = 0;
  let forgettingCrashes = 0;
  let unforgotten = 0;
  let unreadable = 0;
  for (let step = 0; step < 40; step++) {
    let nextState = state;
    let next = forgotten;
    const items = [...state.fields.keys()].filter((id) => [...state.items.adds.values()].includes(id));
    const roll = random();
    if (roll < 0.35 || items.length === 0) {
      nextState = addItem(state, clock, `item ${step}`).state;
    } else if (roll < 0.6) {
      nextState = removeItem(state, pick(random, items));
    } else if (state.items.removed.size > 0) {
      const some = [...state.items.removed].filter(() => random() < 0.6);
      if (some.length > 0) {
        nextState = clearTombstones(state, some);
        next = mergeForgotten(forgotten, some);
        for (const tag of some) everForgot.add(tag);
      }
    }
    const nextFrontier = mergeFrontiers(frontier, frontierOf(nextState));
    if (random() < 0.5) {
      const length = encodeSaved(nextState, nextFrontier, undefined, next).length;
      pick(random, copies).tearNextWrite(randomInt(random, length + 1), pick(random, MODES));
    }
    try {
      saveChecklist(copies, nextState, nextFrontier, undefined, next);
      state = nextState;
      frontier = nextFrontier;
      forgotten = next;
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      crashes++;
      if (next.size > forgotten.size) forgettingCrashes++;
      const loaded = loadChecklist(copies);
      if (loaded.outcome === "unreadable") {
        unreadable++;
        break;
      }
      // The device starts again from what it could read.
      state = loaded.state;
      frontier = loaded.frontier;
      forgotten = loaded.forgotten;
    }
    for (const copy of copies) copy.disarm();
    // Whatever the device forgot is either still in its list, or remembered. Never gone from both.
    for (const tag of everForgot) {
      if (gone(state, tag) && !forgotten.has(tag)) unforgotten++;
    }
  }
  return { crashes, forgettingCrashes, unforgotten, unreadable };
}

describe("crashes that follow each other while a device forgets", () => {
  it(
    "never leave a removal gone from the list without the memory of it, and always leave something to read, over 200 histories",
    () => {
      let crashes = 0;
      let forgettingCrashes = 0;
      for (let seed = 0; seed < 200; seed++) {
        const result = walk(seed);
        expect(result.unforgotten, `seed ${seed}`).toBe(0);
        expect(result.unreadable, `seed ${seed}`).toBe(0);
        crashes += result.crashes;
        forgettingCrashes += result.forgettingCrashes;
      }
      expect(crashes).toBeGreaterThan(1_000);
      expect(forgettingCrashes).toBeGreaterThan(150);
    },
    SLOW_TEST_MS,
  );
});
