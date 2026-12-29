import { describe, expect, it } from "vitest";
import { listItems, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { encodeSaved } from "../src/codec";
import { canonicalForm } from "../src/digest";
import { dominates, type Frontier } from "../src/frontier";
import { Peer, type SyncMessage } from "../src/peer";
import { loadChecklist, saveChecklist, type LoadResult } from "../src/persist";
import { clearTombstones } from "../src/tombstones";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const SLOW_TEST_MS = 60_000;
const MODES: TearMode[] = ["truncate", "overlay"];

const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

/** What a person sees: the items that are not removed, with what they say. */
function visible(checklist: ChecklistState): string {
  return JSON.stringify(listItems(checklist).map(({ id, text, done }) => [id, text, done]));
}

type Before = "both copies current" | "the first copy is behind" | "the second copy is behind";
const BEFORE: Before[] = ["both copies current", "the first copy is behind", "the second copy is behind"];

/**
 * A phone that saves to two copies, with three items of which it has removed two, and a laptop that
 * holds all of that too, so that the phone knows it can forget the removals. A copy that is behind
 * holds the list from before the removals, where the items are all there and nothing is removed, which
 * is what a crash in the middle of an earlier save leaves.
 */
function phoneReadyToForget(before: Before) {
  const copies = [new TearingStore(), new TearingStore()];
  const save = (checklist: ChecklistState, frontier: Frontier) => saveChecklist(copies, checklist, frontier);
  const phone = new Peer("phone", new HybridClock("phone", () => 1_000), () => {}, { onChange: save });
  const laptop = new Peer("laptop", new HybridClock("laptop", () => 1_000), () => {});
  const milk = phone.add("milk");
  const eggs = phone.add("eggs");
  phone.add("bread");
  const older = { state: phone.state, frontier: phone.frontier };
  laptop.receive("phone", state(phone.state));
  phone.remove(milk);
  phone.remove(eggs);
  laptop.receive("phone", state(phone.state));
  // The laptop holds everything the phone does, so its greeting has the same fingerprint.
  phone.receive("laptop", { kind: "hello", digest: laptop.digest() });
  const behind = encodeSaved(older.state, older.frontier);
  if (before === "the first copy is behind") (copies[0] as TearingStore).write(behind);
  if (before === "the second copy is behind") (copies[1] as TearingStore).write(behind);
  return { phone, laptop, copies, save, older, milk, eggs };
}

/** What the phone holds before it forgets, and after. */
function bothSides(before: Before) {
  const { phone, copies } = phoneReadyToForget(before);
  const held = phone.state;
  const frontier = phone.frontier;
  const forgotten = phone.clearable(["laptop"]);
  return { held, frontier, forgotten, after: clearTombstones(held, forgotten), copies };
}

describe("saving a checklist that has forgotten its removals", () => {
  it("is set up so that the phone holds two removals and can forget both", () => {
    const { held, forgotten, after } = bothSides("both copies current");
    expect(held.items.removed.size).toBe(2);
    expect(forgotten).toHaveLength(2);
    expect(after.items.removed.size).toBe(0);
    expect(visible(after)).toBe(visible(held));
  });

  it("leaves the same list, a smaller document and every stamp in the frontier when nothing goes wrong", () => {
    for (const before of BEFORE) {
      const { phone, copies } = phoneReadyToForget(before);
      const held = phone.state;
      const heldFrontier = phone.frontier;
      const size = (copies[0] as TearingStore).read()?.length as number;
      expect(phone.clear(["laptop"])).toBe(2);
      const loaded = loadChecklist(copies);
      expect(loaded.outcome, before).toBe("ok");
      expect(loaded.state.items.removed.size, before).toBe(0);
      expect(visible(loaded.state), before).toBe(visible(held));
      expect(dominates(loaded.frontier, heldFrontier), before).toBe(true);
      // A copy that was not behind was bigger, and the one that was behind has no removals to forget.
      if (before !== "the first copy is behind") expect((copies[0] as TearingStore).read()?.length as number, before).toBeLessThan(size);
    }
  });

  it("would bring the items back from a copy that is behind, if that copy were left in place beside a forgotten one", () => {
    // This is the harm that the order of a save prevents: the copies that are behind are written first.
    const { older, after, held } = (() => {
      const ready = phoneReadyToForget("both copies current");
      const forgotten = ready.phone.clearable(["laptop"]);
      return { older: ready.older, after: clearTombstones(ready.phone.state, forgotten), held: ready.phone.state };
    })();
    const copies = [new TearingStore(encodeSaved(after, older.frontier)), new TearingStore(encodeSaved(older.state, older.frontier))];
    const loaded = loadChecklist(copies);
    expect(visible(loaded.state)).not.toBe(visible(held));
    expect(listItems(loaded.state)).toHaveLength(3);
  });

  it(
    "never brings an item back or loses one, whichever copy is cut short and wherever, and a second save cut short after a restart is no worse",
    () => {
      const random = mulberry32(31);
      let forgottenByCrash = 0;
      let keptByCrash = 0;
      let restarts = 0;
      let points = 0;

      for (const before of BEFORE) {
        const { held, frontier, after } = bothSides(before);
        const wanted = new Set([canonicalForm(held), canonicalForm(after)]);
        const checkLoaded = (loaded: LoadResult, label: string): void => {
          expect(["ok", "recovered"], label).toContain(loaded.outcome);
          expect(visible(loaded.state), `${label}: the list`).toBe(visible(held));
          expect(wanted.has(canonicalForm(loaded.state)), `${label}: nothing but the list from before or after`).toBe(true);
          expect(dominates(loaded.frontier, frontier), `${label}: the frontier`).toBe(true);
        };
        const length = encodeSaved(after, frontier).length;

        for (const mode of MODES) {
          for (const crashing of [0, 1]) {
            for (let keep = 0; keep <= length; keep++) {
              const label = `${before}, ${mode}, copy ${crashing}, ${keep} of ${length} characters`;
              const { phone, laptop, copies, save } = phoneReadyToForget(before);
              (copies[crashing] as TearingStore).tearNextWrite(keep, mode);
              expect(() => phone.clear(["laptop"]), label).toThrow(Crash);
              (copies[crashing] as TearingStore).disarm();
              const loaded = loadChecklist(copies);
              checkLoaded(loaded, label);
              points++;
              if (loaded.state.items.removed.size === 0) forgottenByCrash++;
              else keptByCrash++;

              if (random() < 0.04) {
                // The phone starts again, hears from the laptop that has still got the removals, and forgets them again.
                const restarted = new Peer("phone", new HybridClock("phone", () => 1_000), () => {}, {
                  state: loaded.state,
                  frontier: loaded.frontier,
                  onChange: save,
                });
                restarted.receive("laptop", state(laptop.state));
                restarted.receive("laptop", { kind: "hello", digest: laptop.digest() });
                const second = randomInt(random, 2);
                const cut = randomInt(random, length + 1);
                (copies[second] as TearingStore).tearNextWrite(cut, pick(random, MODES));
                expect(() => restarted.clear(["laptop"]), `${label}, then copy ${second} after ${cut}`).toThrow(Crash);
                (copies[second] as TearingStore).disarm();
                checkLoaded(loadChecklist(copies), `${label}, then copy ${second} after ${cut}`);
                restarts++;
              }
            }
          }
        }
      }
      expect(points).toBeGreaterThan(5_000);
      // Both outcomes happen: a cut early enough leaves the removals, a late one leaves them forgotten.
      expect(forgottenByCrash).toBeGreaterThan(100);
      expect(keptByCrash).toBeGreaterThan(100);
      expect(restarts).toBeGreaterThan(100);
    },
    SLOW_TEST_MS,
  );
});
