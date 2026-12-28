import { describe, expect, it } from "vitest";
import {
  addItem,
  emptyChecklist,
  mergeChecklists,
  type ChecklistState,
} from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { dominates, frontierOf, observe, sameFrontier, type Frontier } from "../src/frontier";
import type { Hlc } from "../src/hlc";
import { loadChecklist, saveChecklist } from "../src/persist";
import { MemoryStore, type Store } from "../src/store";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";
import { V1_MILK } from "./helpers/v1-documents";

const SLOW_TEST_MS = 60_000;
const MODES: TearMode[] = ["truncate", "overlay"];

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

function listWith(node: string, wall: number, ...texts: string[]): ChecklistState {
  const clock = new HybridClock(node, () => wall);
  let state = emptyChecklist();
  for (const text of texts) state = addItem(state, clock, text).state;
  return state;
}

/** A store that remembers when it was written. */
function logged(inner: Store, name: string, order: string[]): Store {
  return { read: () => inner.read(), write: (text) => (order.push(name), inner.write(text)) };
}

describe("the order of the writes, with frontiers", () => {
  const state = listWith("phone", 1_000, "milk");
  const behind = frontierOf(state);
  const ahead = observe(behind, stamp("laptop", 9_000, 2));

  it("writes a copy whose frontier is behind before a copy whose frontier is up to date, with the same checklist", () => {
    const order: string[] = [];
    const current = new MemoryStore(encodeSaved(state, ahead));
    const old = new MemoryStore(encodeSaved(state, behind));
    saveChecklist([logged(current, "current", order), logged(old, "behind", order)], state, ahead);
    expect(order).toEqual(["behind", "current"]);
  });

  it("keeps the order it was given when every copy holds the same checklist and frontier", () => {
    const order: string[] = [];
    const copies = ["one", "two", "three"].map((name) => logged(new MemoryStore(encodeSaved(state, ahead)), name, order));
    saveChecklist(copies, state, ahead);
    expect(order).toEqual(["one", "two", "three"]);
  });

  it("counts a version 1 copy as behind when the other copy's frontier is ahead of the checklist", () => {
    const order: string[] = [];
    const milk = loadChecklist([new MemoryStore(V1_MILK)]);
    const farther = observe(milk.frontier, stamp("phone", 5_000));
    const saved = new MemoryStore(encodeSaved(milk.state, farther));
    saveChecklist([logged(saved, "saved", order), logged(new MemoryStore(V1_MILK), "version 1", order)], milk.state, farther);
    expect(order).toEqual(["version 1", "saved"]);
  });

  it("counts a version 1 copy as up to date when nothing is ahead of its checklist", () => {
    const order: string[] = [];
    const milk = loadChecklist([new MemoryStore(V1_MILK)]);
    saveChecklist(
      [logged(new MemoryStore(V1_MILK), "first", order), logged(new MemoryStore(V1_MILK), "second", order)],
      milk.state,
      milk.frontier,
    );
    expect(order).toEqual(["first", "second"]);
  });
});

/** Save over copies holding `olderText`, with copy `crashing` torn after `keep` characters. */
function crashDuringSave(olderText: string, newer: ChecklistState, frontier: Frontier, copies: number, crashing: number, keep: number, mode: TearMode) {
  const stores = Array.from({ length: copies }, () => new TearingStore(olderText));
  stores[crashing]?.tearNextWrite(keep, mode);
  expect(() => saveChecklist(stores, newer, frontier)).toThrow(Crash);
  return stores;
}

describe("a crash while the frontier alone moves on", () => {
  // The checklist is the same before and after; only the frontier is ahead. It is the case that
  // makes the frontier worth saving, since nothing in the checklist says it has moved.
  const state = listWith("phone", 1_000, "milk", "eggs");
  const olderFrontier = frontierOf(state);
  const newerFrontier = observe(olderFrontier, stamp("phone", 7_000, 3));
  const olderText = encodeSaved(state, olderFrontier);
  const length = encodeSaved(state, newerFrontier).length;

  it(
    "leaves either the older frontier or the newer one, never less than the older, at every crash point",
    () => {
      let points = 0;
      for (const mode of MODES) {
        for (const crashing of [0, 1]) {
          for (let keep = 0; keep <= length; keep++) {
            const label = `${mode}, copy ${crashing}, ${keep} of ${length}`;
            const result = loadChecklist(crashDuringSave(olderText, state, newerFrontier, 2, crashing, keep, mode));
            expect(canonicalForm(result.state), label).toBe(canonicalForm(state));
            expect(dominates(result.frontier, olderFrontier), label).toBe(true);
            expect(sameFrontier(result.frontier, olderFrontier) || sameFrontier(result.frontier, newerFrontier), label).toBe(true);
            expect(["ok", "recovered"], label).toContain(result.outcome);
            points++;
          }
        }
      }
      expect(points).toBeGreaterThan(1_000);
    },
    SLOW_TEST_MS,
  );

  it("is repaired by the next save, which writes the copy that is behind first", () => {
    const stores = crashDuringSave(olderText, state, newerFrontier, 2, 0, length, "truncate");
    // Copy 0 holds the newer frontier in full, and copy 1 was never touched, so it is the one behind.
    expect(decodeChecklist(stores[1]?.read() as string)).toMatchObject({ ok: true });
    const loaded = loadChecklist(stores);
    expect(sameFrontier(loaded.frontier, newerFrontier)).toBe(true);
    saveChecklist(stores, loaded.state, loaded.frontier);
    for (const copy of stores) {
      const result = decodeChecklist(copy.read() as string);
      expect(result.ok && sameFrontier(result.frontier, newerFrontier)).toBe(true);
    }
  });
});

describe("a crash while a version 1 copy is being replaced by a version 2 one", () => {
  it(
    "leaves either the old checklist or the new one, and a frontier that is never behind the checklist",
    () => {
      const older = loadChecklist([new MemoryStore(V1_MILK)]);
      const newer = mergeChecklists(older.state, listWith("laptop", 2_000, "eggs"));
      const frontier = frontierOf(newer);
      const length = encodeSaved(newer, frontier).length;
      let points = 0;
      for (const mode of MODES) {
        for (const crashing of [0, 1]) {
          for (let keep = 0; keep <= length; keep++) {
            const label = `${mode}, copy ${crashing}, ${keep} of ${length}`;
            const stores = [new TearingStore(V1_MILK), new TearingStore(V1_MILK)];
            stores[crashing]?.tearNextWrite(keep, mode);
            expect(() => saveChecklist(stores, newer, frontier), label).toThrow(Crash);
            const result = loadChecklist(stores);
            const got = canonicalForm(result.state);
            expect(got === canonicalForm(older.state) || got === canonicalForm(newer), label).toBe(true);
            expect(dominates(result.frontier, frontierOf(result.state)), label).toBe(true);
            expect(["ok", "recovered"], label).toContain(result.outcome);
            points++;
          }
        }
      }
      expect(points).toBeGreaterThan(1_000);
    },
    SLOW_TEST_MS,
  );

  it("is finished by the next save, which leaves every copy in version 2", () => {
    const older = loadChecklist([new MemoryStore(V1_MILK)]);
    const newer = mergeChecklists(older.state, listWith("laptop", 2_000, "eggs"));
    const stores = [new TearingStore(V1_MILK), new TearingStore(V1_MILK)];
    stores[0]?.tearNextWrite(40, "truncate");
    expect(() => saveChecklist(stores, newer)).toThrow(Crash);
    const loaded = loadChecklist(stores);
    expect(loaded.versions).toEqual([undefined, 1]);
    saveChecklist(stores, loaded.state, loaded.frontier);
    expect(loadChecklist(stores).versions).toEqual([2, 2]);
  });
});

/** A series of states, each holding everything the one before did, with a frontier that sometimes moves alone. */
function growingChain(seed: number, steps: number): { state: ChecklistState; frontier: Frontier }[] {
  const random = mulberry32(seed * 13 + 5);
  const chain: { state: ChecklistState; frontier: Frontier }[] = [];
  let sofar = emptyChecklist();
  let frontier: Frontier = frontierOf(sofar);
  let wall = 5_000_000;
  for (const snapshot of simulateChecklist(seed, steps).snapshots) {
    sofar = mergeChecklists(sofar, snapshot);
    frontier = observe(frontier, stamp(pick(random, ["a", "b", "c", "gone"]), wall++, randomInt(random, 3)));
    for (const next of frontierOf(sofar)) frontier = observe(frontier, next[1]);
    const last = chain.at(-1);
    if (!last || canonicalForm(last.state) !== canonicalForm(sofar) || !sameFrontier(last.frontier, frontier)) {
      chain.push({ state: sofar, frontier });
    }
  }
  return chain;
}

interface Walk {
  readonly crashes: number;
  /** Times a restart came back with a frontier behind the one the device held before the save that crashed. */
  readonly frontierRegressions: number;
  readonly unreadable: number;
}

/** One device saving again and again with a crash in about half of the saves, restarting from what it can read. */
function walk(seed: number): Walk {
  const random = mulberry32(seed * 7 + 3);
  const chain = growingChain(seed, 40);
  const copies = [new TearingStore(), new TearingStore()];
  const first = chain[0];
  if (!first) throw new Error("no chain");
  saveChecklist(copies, first.state, first.frontier);
  let held = first.frontier;
  let crashes = 0;
  let frontierRegressions = 0;
  let unreadable = 0;
  for (const next of chain.slice(1)) {
    if (random() < 0.5) {
      const length = encodeSaved(next.state, next.frontier).length;
      pick(random, copies).tearNextWrite(randomInt(random, length + 1), pick(random, MODES));
    }
    try {
      saveChecklist(copies, next.state, next.frontier);
      held = next.frontier;
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      crashes++;
      const loaded = loadChecklist(copies);
      if (loaded.outcome === "unreadable") {
        unreadable++;
        break;
      }
      if (!dominates(loaded.frontier, held)) frontierRegressions++;
      held = loaded.frontier;
    }
    for (const copy of copies) copy.disarm();
  }
  return { crashes, frontierRegressions, unreadable };
}

describe("crashes that follow each other while the frontier moves ahead of the checklist", () => {
  it(
    "never lose any of the frontier the device held, over 200 histories",
    () => {
      let crashes = 0;
      for (let seed = 0; seed < 200; seed++) {
        const result = walk(seed);
        expect(result.frontierRegressions, `seed ${seed}`).toBe(0);
        expect(result.unreadable, `seed ${seed}`).toBe(0);
        crashes += result.crashes;
      }
      expect(crashes).toBeGreaterThan(1_000);
    },
    SLOW_TEST_MS,
  );
});
