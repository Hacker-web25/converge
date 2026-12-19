import { Cluster, loadChecklist, type ClusterOptions, type Peer } from "../../src/index";
import { newLog, recordChange, type ChecklistLog } from "./checklist-sim";
import { mulberry32, pick, randomInt } from "./prng";
import { Crash, TearingStore, type TearMode } from "./tearing-store";

export const IDS = ["a", "b", "c", "d"];
const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];

/** Apply one random local edit to a peer and record what it did in the log. */
function editRandomly(random: () => number, peer: Peer, log: ChecklistLog, label: string): void {
  const before = peer.state;
  const visible = peer.items().map((item) => item.id);
  const hidden = [...peer.state.fields.keys()].filter((id) => !visible.includes(id));
  const roll = random();

  if (roll < 0.3 || (visible.length === 0 && hidden.length === 0)) {
    peer.add(label);
  } else if (roll < 0.5 && visible.length > 0) {
    peer.setText(pick(random, visible), label);
  } else if (roll < 0.7 && visible.length > 0) {
    peer.setDone(pick(random, visible), random() < 0.5);
  } else if (roll < 0.85 && visible.length > 0) {
    peer.remove(pick(random, visible));
  } else if (hidden.length > 0) {
    peer.restore(pick(random, hidden));
  } else {
    peer.add(label);
  }
  recordChange(log, before, peer.state);
}

/** A random split of the devices into two non-empty groups. */
function randomSplit(random: () => number): string[][] {
  const shuffled = [...IDS];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(random, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j] as string, shuffled[i] as string];
  }
  const cut = 1 + randomInt(random, IDS.length - 1);
  return [shuffled.slice(0, cut), shuffled.slice(cut)];
}

export interface ClusterRun {
  readonly cluster: Cluster;
  readonly log: ChecklistLog;
  readonly options: ClusterOptions;
  /** How long it took to converge after the network was healed, or undefined if it never did. */
  readonly tookMs: number | undefined;
  readonly edits: number;
  readonly partitions: number;
  /** How many times a device was restarted (0 unless crashes were asked for). */
  readonly restarts: number;
  /** How many of those happened in the middle of a save, leaving one copy cut short. */
  readonly tornSaves: number;
  /** How many restarts found a damaged copy and had to use the other one. */
  readonly recoveredRestarts: number;
  /** How many restarts found nothing readable at all. */
  readonly unreadableRestarts: number;
  /** How many of those were devices that were holding something at the time, which was then lost. */
  readonly unreadableWithData: number;
  /** Each device's two copies, when crashes were asked for. */
  readonly copies: ReadonlyMap<string, readonly TearingStore[]> | undefined;
}

export interface ClusterSimOptions {
  /**
   * Also crash and restart devices at random. Devices then keep two copies each;
   * a restart brings a device back from them with a clock that may be minutes off,
   * and some restarts cut a save short part way through, damaging one copy.
   * Default false, and a run without it is exactly what it always was.
   */
  readonly crashes?: boolean;
}

/**
 * One random history on four devices: a randomly bad network, clocks that are
 * off by up to a minute, and a schedule of edits, partitions and heals. At the
 * end the network is healed and the cluster runs until the devices agree.
 */
export function simulateCluster(
  seed: number,
  steps = 200,
  limitMs = 300_000,
  { crashes = false }: ClusterSimOptions = {},
): ClusterRun {
  const random = mulberry32(seed);
  const copies = crashes
    ? new Map(IDS.map((id) => [id, [new TearingStore(), new TearingStore()] as const]))
    : undefined;
  const options: ClusterOptions = {
    dropRate: pick(random, [0, 0.2, 0.5]),
    duplicateRate: pick(random, [0, 0.2, 0.5]),
    minDelay: 1,
    maxDelay: pick(random, [10, 100, 400]),
    gossipEvery: 50,
    skews: Object.fromEntries(IDS.map((id) => [id, randomInt(random, 120_001) - 60_000])),
    ...(copies ? { storage: (id: string) => copies.get(id)! } : {}),
  };
  const cluster = new Cluster(IDS, mulberry32(seed + 1), options);
  const log = newLog();
  let edits = 0;
  let partitions = 0;
  let restarts = 0;
  let tornSaves = 0;
  let recoveredRestarts = 0;
  let unreadableRestarts = 0;
  let unreadableWithData = 0;
  // Crash decisions have a random stream of their own, so turning crashes on
  // does not change which edits, partitions and heals the schedule would make.
  const crashRandom = mulberry32(seed + 2);

  /** Restart a device, counting what it found in its copies on the way back. */
  const restartDevice = (id: string, wallOffset: number): Peer => {
    const { outcome } = loadChecklist(copies!.get(id)!);
    if (outcome === "recovered") recoveredRestarts++;
    if (outcome === "unreadable") {
      unreadableRestarts++;
      if (cluster.peer(id).state.fields.size > 0) unreadableWithData++;
    }
    restarts++;
    return cluster.restart(id, wallOffset);
  };

  /** A device dies while saving: one of its two copies is cut short, then it restarts. */
  const crashDuringSave = (id: string, act: () => void, afterwards: (revived: Peer) => void) => {
    const mine = copies!.get(id)!;
    const target = mine[randomInt(crashRandom, 2)]!;
    target.tearNextWrite(randomInt(crashRandom, 600), pick<TearMode>(crashRandom, ["truncate", "overlay"]));
    try {
      act();
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      tornSaves++;
      afterwards(restartDevice(id, randomInt(crashRandom, 240_001) - 120_000));
    } finally {
      for (const copy of mine) copy.disarm();
    }
  };

  for (let step = 0; step < steps; step++) {
    cluster.run(10 + randomInt(random, 40));
    const roll = random();
    if (roll < 0.05) {
      cluster.network.partition(randomSplit(random));
      partitions++;
    } else if (roll < 0.1) {
      cluster.network.heal();
    }
    if (random() < 0.5) {
      editRandomly(random, pick(random, cluster.peers), log, `${pick(random, WORDS)} #${step}`);
      edits++;
    }

    if (copies && crashRandom() < 0.1) {
      const id = pick(crashRandom, IDS);
      const kind = pick(crashRandom, ["restart", "edit", "receive"] as const);
      if (kind === "restart") {
        restartDevice(id, randomInt(crashRandom, 240_001) - 120_000);
      } else if (kind === "edit") {
        // A local edit whose save is cut short. If the cut lands on the second copy,
        // the first already holds the edit and it comes back after the restart, so
        // whatever survived is logged as the edit it was.
        const before = cluster.peer(id).state;
        crashDuringSave(
          id,
          () => editRandomly(crashRandom, cluster.peer(id), log, `crash ${step}`),
          (revived) => recordChange(log, before, revived.state),
        );
      } else {
        // A state arriving from another device whose save is cut short. Whatever
        // survives came from edits that are already in the log.
        const from = pick(crashRandom, IDS.filter((other) => other !== id));
        const state = cluster.peer(from).state;
        crashDuringSave(
          id,
          () => cluster.peer(id).receive(from, { kind: "state", state, reply: false }),
          () => {},
        );
      }
    }
  }

  cluster.network.heal();
  const tookMs = cluster.runUntilConverged(limitMs);
  return { cluster, log, options, tookMs, edits, partitions, restarts, tornSaves, recoveredRestarts, unreadableRestarts, unreadableWithData, copies };
}
