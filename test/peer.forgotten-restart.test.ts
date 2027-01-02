import { describe, expect, it } from "vitest";
import type { ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { canonicalForm } from "../src/digest";
import { sameForgotten } from "../src/forgotten";
import { sameFrontier } from "../src/frontier";
import { Peer, type SyncMessage } from "../src/peer";
import { mulberry32, pick, randomInt } from "./helpers/prng";

/**
 * What a device remembers having forgotten should make a restart invisible. A device that is stopped and started again
 * from what it saved (its list, its frontier, and `Peer.forgotten()`) must treat every message exactly as one that never
 * stopped. Here one device is restarted before every message and another runs on, and a third is restarted the way a
 * device was before the memory was saved, without the tags. The first two must agree at every step, and the third must
 * not, or the histories would not be showing anything.
 */

const WALL = 1_000;
const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

function peerAt(id: string, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => WALL), () => {}, options);
}

/** The device again, as it is when it starts from what it saved. `keepMemory` is false for a device that did not save the tags. */
function restarted(device: Peer, keepMemory: boolean): Peer {
  return peerAt("phone", {
    state: device.state,
    frontier: device.frontier,
    ...(keepMemory ? { forgotten: device.forgotten() } : {}),
  });
}

interface Outcome {
  readonly agreed: boolean;
  readonly turnedAway: number;
  readonly firstDivergence: number | undefined;
  readonly forgotSomething: boolean;
}

/**
 * One history. The phone holds a list of items and forgets the removals it holds, as the laptop keeps editing and a
 * stale device that never heard of the removals keeps sending lists from before them, some of them old snapshots. Returns
 * whether the device that restarts every time agreed with the one that ran on, at every step, and how often an add of a
 * forgotten tag came in that the memory had to turn away.
 */
function history(seed: number, restartKeepsMemory: boolean): Outcome & { readonly lostMemoryDiverged: boolean } {
  const random = mulberry32(seed);
  const phone = peerAt("phone");
  const laptop = peerAt("laptop");
  const stale = peerAt("stale");
  const ids: string[] = [];
  for (const text of ["milk", "eggs", "bread", "rice", "tea", "salt"]) ids.push(phone.add(text));
  laptop.receive("phone", state(phone.state));
  stale.receive("phone", state(phone.state));
  const snapshots: ChecklistState[] = [stale.state];
  for (const id of ids.filter(() => random() < 0.6)) laptop.remove(id);
  phone.receive("laptop", state(laptop.state));
  phone.clear([]);

  let running = phone;
  let stopping = restarted(phone, restartKeepsMemory);
  let forgetting = restarted(phone, false);
  let turnedAway = 0;
  let firstDivergence: number | undefined;
  let lostMemoryDiverged = false;
  const forgotSomething = phone.forgotten().size > 0;

  for (let step = 0; step < 40; step++) {
    const kind = randomInt(random, 6);
    if (kind === 0) {
      laptop.add(`laptop ${step}`);
    } else if (kind === 1) {
      const live = laptop.items();
      if (live.length > 0) laptop.remove(pick(random, live).id);
    } else if (kind === 2) {
      stale.add(`stale ${step}`);
      snapshots.push(stale.state);
    } else if (kind === 3) {
      running.clear([]);
      stopping.clear([]);
      forgetting.clear([]);
    }
    // A list that is sent: the laptop's, the stale device's as it is, or the stale device's as it was.
    const sender = randomInt(random, 3);
    const sent = sender === 0 ? laptop.state : sender === 1 ? stale.state : pick(random, snapshots);
    const message = state(sent);
    for (const tag of running.forgotten()) if (sent.items.adds.has(tag)) turnedAway++;
    running.receive("sender", message);
    stopping.receive("sender", message);
    forgetting.receive("sender", message);
    // Every message is followed by a restart of the second and third devices.
    stopping = restarted(stopping, restartKeepsMemory);
    forgetting = restarted(forgetting, false);
    const same =
      canonicalForm(running.state) === canonicalForm(stopping.state) &&
      sameFrontier(running.frontier, stopping.frontier) &&
      sameForgotten(running.forgotten(), stopping.forgotten());
    if (!same && firstDivergence === undefined) firstDivergence = step;
    if (canonicalForm(running.state) !== canonicalForm(forgetting.state)) lostMemoryDiverged = true;
  }
  return { agreed: firstDivergence === undefined, turnedAway, firstDivergence, forgotSomething, lostMemoryDiverged };
}

describe("a Peer that restarts from what it saved, before every message", () => {
  it("holds exactly what a Peer that never stopped holds, after every message, in 150 random histories", () => {
    let turnedAway = 0;
    for (let seed = 0; seed < 150; seed++) {
      const outcome = history(seed, true);
      expect(outcome.agreed, `seed ${seed} first differed at step ${outcome.firstDivergence}`).toBe(true);
      turnedAway += outcome.turnedAway;
    }
    // The histories had something to turn away, or agreeing would mean nothing.
    expect(turnedAway).toBeGreaterThan(10_000);
  });

  it("does not, when the tags are not saved: the add of a forgotten removal comes back in many of the same histories", () => {
    let diverged = 0;
    let agreed = 0;
    for (let seed = 0; seed < 150; seed++) {
      const outcome = history(seed, false);
      if (!outcome.agreed) diverged++;
      else agreed++;
    }
    expect(diverged).toBeGreaterThan(140);
    expect(diverged + agreed).toBe(150);
  });

  it("has a memory to start from in every history, and a device without it goes wrong in nearly every one", () => {
    const outcomes = Array.from({ length: 50 }, (_, seed) => history(seed, true));
    expect(outcomes.filter((outcome) => outcome.forgotSomething).length).toBe(50);
    expect(outcomes.filter((outcome) => outcome.lostMemoryDiverged).length).toBeGreaterThan(45);
  });
});
