import { describe, expect, it } from "vitest";
import type { ChecklistState } from "../src/checklist";
import { Cluster, type Peer, type Store } from "../src/index";
import { newLog, recordChange, type ChecklistLog } from "./helpers/checklist-sim";
import { expectedItems } from "./helpers/checklist-model";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const IDS = ["a", "b", "c", "d"];
const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];

/** One random edit of one device, recorded in the log. Removals are common, so there is a lot to forget. */
function edit(random: () => number, peer: Peer, log: ChecklistLog, label: string): void {
  const before = peer.state;
  const visible = peer.items().map((item) => item.id);
  const hidden = [...peer.state.fields.keys()].filter((id) => !visible.includes(id));
  const roll = random();
  if (roll < 0.3 || (visible.length === 0 && hidden.length === 0)) peer.add(label);
  else if (roll < 0.4 && visible.length > 0) peer.setText(pick(random, visible), label);
  else if (roll < 0.5 && visible.length > 0) peer.setDone(pick(random, visible), random() < 0.5);
  else if (roll < 0.8 && visible.length > 0) peer.remove(pick(random, visible));
  else if (hidden.length > 0) peer.restore(pick(random, hidden));
  else peer.add(label);
  recordChange(log, before, peer.state);
}

function randomSplit(random: () => number): string[][] {
  const shuffled = [...IDS];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(random, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j] as string, shuffled[i] as string];
  }
  const cut = 1 + randomInt(random, IDS.length - 1);
  return [shuffled.slice(0, cut), shuffled.slice(cut)];
}

/** A list a device held at some moment, which a message that was slow on its way can still carry long after. */
interface Snapshot {
  readonly from: string;
  readonly state: ChecklistState;
}

export interface Run {
  readonly cluster: Cluster;
  readonly log: ChecklistLog;
  readonly forgotten: ReadonlySet<string>;
  readonly settledAfterMs: number | undefined;
  readonly forgottenDuringRun: number;
  readonly restarts: number;
  readonly crashes: number;
  /** Lists from before a removal was forgotten that were handed to a device long after, with an add alive in them that was forgotten. */
  readonly staleWithForgottenAdds: number;
}

/**
 * A random history of four devices on a network that loses, repeats and reorders messages, with partitions, restarts
 * and saves that crash, in which devices forget what they can as they go. A device that restarts starts from what it
 * saved, and lists that devices held earlier are handed to devices again at random moments, as a message that was
 * slow on its way would hand them: a list from before a removal, with the add of it alive. Every device on the
 * roster has shown that it holds a removal before anyone forgets it, so the only thing between such a list and
 * the item coming back on a device is that the device remembers having forgotten the removal, which is what a
 * device that restarts has to have saved.
 */
export function simulate(seed: number, steps = 90): Run {
  const random = mulberry32(seed);
  const crashRandom = mulberry32(seed + 2);
  const copies = new Map(IDS.map((id) => [id, [new TearingStore(), new TearingStore()] as const]));
  const cluster = new Cluster(IDS, mulberry32(seed + 1), {
    dropRate: pick(random, [0, 0.2, 0.4]),
    duplicateRate: pick(random, [0, 0.2, 0.4]),
    minDelay: 1,
    maxDelay: pick(random, [10, 100, 300]),
    gossipEvery: 40,
    skews: Object.fromEntries(IDS.map((id) => [id, randomInt(random, 20_001) - 10_000])),
    storage: (id) => copies.get(id) as readonly Store[],
    peer: { wholeStateUpTo: 6, pieceSize: 4 },
  });
  const log = newLog();
  const forgotten = new Set<string>();
  const snapshots: Snapshot[] = [];
  let forgottenDuringRun = 0;
  let restarts = 0;
  let crashes = 0;
  let staleWithForgottenAdds = 0;

  const clearDevice = (id: string): void => {
    const peer = cluster.peer(id);
    const ready = peer.clearable(IDS);
    const count = peer.clear(IDS);
    if (count > 0) {
      for (const tag of ready) forgotten.add(tag);
      forgottenDuringRun += count;
    }
  };

  /** After every step, no device holds alive an add whose removal some device forgot. */
  const check = (where: string): void => {
    for (const viewer of cluster.peers) {
      for (const [tag] of viewer.state.items.adds) {
        if (viewer.state.items.removed.has(tag)) continue;
        expect(forgotten.has(tag), `${where}: ${viewer.id} holds the add ${tag}, whose removal was forgotten, alive`).toBe(false);
      }
    }
  };

  const restart = (id: string): Peer => {
    restarts++;
    return cluster.restart(id, randomInt(crashRandom, 120_001) - 60_000);
  };

  /** Hand a device a list that another device held earlier, as a message that took all this time would. */
  const deliverStale = (): void => {
    if (snapshots.length < 2) return;
    const snapshot = snapshots[randomInt(crashRandom, snapshots.length - 1)] as Snapshot;
    const target = pick(
      crashRandom,
      IDS.filter((id) => id !== snapshot.from),
    );
    for (const [tag] of snapshot.state.items.adds) {
      if (!snapshot.state.items.removed.has(tag) && forgotten.has(tag)) {
        staleWithForgottenAdds++;
        break;
      }
    }
    cluster.peer(target).receive(snapshot.from, { kind: "state", state: snapshot.state, reply: false });
  };

  let partitioned = false;
  for (let step = 0; step < steps; step++) {
    cluster.run(10 + randomInt(random, 50));
    const roll = random();
    if (roll < 0.06) {
      cluster.network.partition(randomSplit(random));
      partitioned = true;
    } else if (roll < 0.12) {
      cluster.network.heal();
      partitioned = false;
    }
    if (random() < 0.6) {
      edit(random, pick(random, cluster.peers), log, `${pick(random, WORDS)} #${step}`);
    }
    if (random() < 0.5) {
      const holder = pick(random, cluster.peers);
      snapshots.push({ from: holder.id, state: holder.state });
    }
    if (random() < 0.45) clearDevice(pick(random, IDS));
    // Devices restart often here, because what a restart loses is what is being tested.
    if (crashRandom() < 0.25) {
      const id = pick(crashRandom, IDS);
      const kind = pick(crashRandom, ["restart", "restart", "clear", "edit"] as const);
      if (kind === "restart") restart(id);
      else {
        // The save is cut short: one of the device's copies is torn, and the device starts again.
        const mine = copies.get(id) as readonly TearingStore[];
        (mine[randomInt(crashRandom, 2)] as TearingStore).tearNextWrite(randomInt(crashRandom, 800), pick<TearMode>(crashRandom, ["truncate", "overlay"]));
        const before = cluster.peer(id).state;
        try {
          if (kind === "clear") clearDevice(id);
          else edit(crashRandom, cluster.peer(id), log, `crash ${step}`);
        } catch (error) {
          if (!(error instanceof Crash)) throw error;
          crashes++;
          recordChange(log, before, restart(id).state);
        } finally {
          for (const copy of mine) copy.disarm();
        }
      }
    }
    if (crashRandom() < 0.4) deliverStale();
    check(`seed ${seed}, step ${step}${partitioned ? " (partitioned)" : ""}`);
  }

  cluster.network.heal();
  let settledAfterMs: number | undefined;
  for (let elapsed = 0; elapsed <= 120_000; elapsed += 100) {
    if (cluster.converged() && cluster.peers.every((peer) => peer.state.items.removed.size === 0)) {
      settledAfterMs = elapsed;
      break;
    }
    cluster.run(100);
    for (const id of IDS) clearDevice(id);
    if (elapsed % 1_000 === 0) deliverStale();
    check(`seed ${seed}, settling at ${elapsed} ms`);
  }
  return { cluster, log, forgotten, settledAfterMs, forgottenDuringRun, restarts, crashes, staleWithForgottenAdds };
}

const SEEDS = 40;

describe("forgetting removals over random histories with restarts and lists that arrive late", () => {
  const runs = Array.from({ length: SEEDS }, (_, seed) => simulate(seed));

  it("never shows an add alive whose removal was forgotten, though devices restart and are handed lists from before it", () => {
    // The check is made after every step inside `simulate`, which fails with the seed and the step.
    expect(runs).toHaveLength(SEEDS);
  });

  it("ends with every device holding the same list and no removal at all", () => {
    for (const [seed, run] of runs.entries()) {
      expect(run.settledAfterMs, `seed ${seed}: did not settle`).toBeDefined();
      for (const peer of run.cluster.peers) {
        expect(peer.state.items.removed.size, `seed ${seed}: ${peer.id}`).toBe(0);
      }
    }
  });

  it("leaves every device with exactly the list the edit log says", () => {
    for (const [seed, run] of runs.entries()) {
      const expected = expectedItems(run.log);
      for (const peer of run.cluster.peers) {
        const actual = peer
          .items()
          .map((item) => ({ id: item.id, text: item.text, done: item.done }))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        expect(actual, `seed ${seed}: ${peer.id}`).toEqual(expected);
      }
    }
  });

  it("is not easy: devices forget, restart and crash, and late lists carry adds that were forgotten", () => {
    const sum = (pick: (run: Run) => number) => runs.reduce((total, run) => total + pick(run), 0);
    expect(sum((run) => run.forgottenDuringRun)).toBeGreaterThan(200);
    expect(sum((run) => run.restarts)).toBeGreaterThan(200);
    expect(sum((run) => run.crashes)).toBeGreaterThan(30);
    expect(sum((run) => run.staleWithForgottenAdds)).toBeGreaterThan(100);
    expect(runs.filter((run) => run.forgotten.size > 0).length).toBeGreaterThan(SEEDS * 0.8);
  });
});
