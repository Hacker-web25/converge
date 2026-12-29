import { describe, expect, it } from "vitest";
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

export interface Run {
  readonly cluster: Cluster;
  readonly log: ChecklistLog;
  /** Every tag that some device forgot the removal of, as soon as any device did. */
  readonly forgotten: ReadonlySet<string>;
  readonly copies: ReadonlyMap<string, readonly TearingStore[]>;
  readonly settledAfterMs: number | undefined;
  readonly forgottenDuringRun: number;
  readonly crashes: number;
  readonly restarts: number;
  readonly removalsAtHeal: number;
  readonly notices: number;
}

/**
 * A random history of four devices on a network that loses, repeats and reorders messages, with
 * partitions, restarts and saves that crash, in which devices forget what they can as they go and
 * each device's view of who holds what is checked after every step. At the end the network is healed
 * and the devices go on forgetting until none holds a removal.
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
  const heldEver = new Map<string, Set<string>>();
  let forgottenDuringRun = 0;
  let crashes = 0;
  let restarts = 0;

  /** Note which devices hold which removals right now. It is called before a device can lose one, so none is missed. */
  const observe = (): void => {
    for (const peer of cluster.peers) {
      for (const tag of peer.state.items.removed) {
        const holders = heldEver.get(tag) ?? new Set<string>();
        holders.add(peer.id);
        heldEver.set(tag, holders);
      }
    }
  };

  /** A device forgets what it can, and the tags it forgot are noted. */
  const clearDevice = (id: string): void => {
    observe();
    const peer = cluster.peer(id);
    const ready = peer.clearable(IDS);
    const count = peer.clear(IDS);
    if (count > 0) {
      for (const tag of ready) forgotten.add(tag);
      forgottenDuringRun += count;
    }
  };

  /** After every step, nothing a device believes about another is wrong, and no forgotten add is alive anywhere. */
  const check = (where: string): void => {
    observe();
    for (const viewer of cluster.peers) {
      for (const tag of viewer.state.items.removed) {
        for (const holder of viewer.holdersOfRemoval(tag)) {
          expect(heldEver.get(tag)?.has(holder), `${where}: ${viewer.id} thinks ${holder} holds ${tag}`).toBe(true);
        }
      }
      for (const [tag] of viewer.state.items.adds) {
        if (viewer.state.items.removed.has(tag)) continue;
        expect(forgotten.has(tag), `${where}: ${viewer.id} holds the add ${tag}, whose removal was forgotten, alive`).toBe(false);
      }
    }
  };

  const restart = (id: string): Peer => {
    observe();
    restarts++;
    return cluster.restart(id, randomInt(crashRandom, 120_001) - 60_000);
  };

  let partitioned = false;
  for (let step = 0; step < steps; step++) {
    cluster.run(10 + randomInt(random, 50));
    observe();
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
    if (random() < 0.45) clearDevice(pick(random, IDS));

    if (crashRandom() < 0.12) {
      const id = pick(crashRandom, IDS);
      const kind = pick(crashRandom, ["restart", "clear", "edit"] as const);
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
          // If the cut landed on the second copy, the first already holds the edit and it is back after
          // the restart, so whatever survived is logged as the edit it was.
          recordChange(log, before, restart(id).state);
        } finally {
          for (const copy of mine) copy.disarm();
        }
      }
    }
    check(`seed ${seed}, step ${step}${partitioned ? " (partitioned)" : ""}`);
  }

  cluster.network.heal();
  const removalsAtHeal = cluster.peers.reduce((sum, peer) => sum + peer.state.items.removed.size, 0);
  let settledAfterMs: number | undefined;
  for (let elapsed = 0; elapsed <= 120_000; elapsed += 100) {
    if (cluster.converged() && cluster.peers.every((peer) => peer.state.items.removed.size === 0)) {
      settledAfterMs = elapsed;
      break;
    }
    cluster.run(100);
    observe();
    for (const id of IDS) clearDevice(id);
    check(`seed ${seed}, settling at ${elapsed} ms`);
  }
  return {
    cluster,
    log,
    forgotten,
    copies,
    settledAfterMs,
    forgottenDuringRun,
    crashes,
    restarts,
    removalsAtHeal,
    notices: cluster.sentByKind.cleared,
  };
}

const SEEDS = 40;

describe("forgetting removals over random histories", () => {
  const runs = Array.from({ length: SEEDS }, (_, seed) => simulate(seed));

  it("ends with every device holding the same list and no removal at all", () => {
    for (const [seed, run] of runs.entries()) {
      expect(run.settledAfterMs, `seed ${seed}: did not settle`).toBeDefined();
      for (const peer of run.cluster.peers) {
        expect(peer.state.items.removed.size, `seed ${seed}: ${peer.id}`).toBe(0);
      }
    }
  });

  it("leaves every device with exactly the list the edit log says, so nothing came back and nothing was lost", () => {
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

  it("keeps every removed item's registers, so it can still be restored", () => {
    for (const [seed, run] of runs.entries()) {
      const everAdded = new Set(run.log.adds.values());
      for (const peer of run.cluster.peers) {
        expect(new Set(peer.state.fields.keys()), `seed ${seed}: ${peer.id}`).toEqual(everAdded);
      }
    }
  });

  it("is not easy: removals pile up, devices forget them while the history runs, and crashes and notices happen", () => {
    const sum = (pick: (run: Run) => number) => runs.reduce((total, run) => total + pick(run), 0);
    expect(sum((run) => run.removalsAtHeal)).toBeGreaterThan(200);
    expect(sum((run) => run.forgottenDuringRun)).toBeGreaterThan(200);
    expect(sum((run) => run.notices)).toBeGreaterThan(50);
    expect(sum((run) => run.crashes)).toBeGreaterThan(10);
    expect(sum((run) => run.restarts)).toBeGreaterThan(50);
    expect(runs.filter((run) => run.forgotten.size > 0).length).toBeGreaterThan(SEEDS * 0.8);
  });
});
