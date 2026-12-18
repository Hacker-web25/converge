import { Cluster, type ClusterOptions, type Peer } from "../../src/index";
import { newLog, recordChange, type ChecklistLog } from "./checklist-sim";
import { mulberry32, pick, randomInt } from "./prng";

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
}

/**
 * One random history on four devices: a randomly bad network, clocks that are
 * off by up to a minute, and a schedule of edits, partitions and heals. At the
 * end the network is healed and the cluster runs until the devices agree.
 */
export function simulateCluster(seed: number, steps = 200, limitMs = 300_000): ClusterRun {
  const random = mulberry32(seed);
  const options: ClusterOptions = {
    dropRate: pick(random, [0, 0.2, 0.5]),
    duplicateRate: pick(random, [0, 0.2, 0.5]),
    minDelay: 1,
    maxDelay: pick(random, [10, 100, 400]),
    gossipEvery: 50,
    skews: Object.fromEntries(IDS.map((id) => [id, randomInt(random, 120_001) - 60_000])),
  };
  const cluster = new Cluster(IDS, mulberry32(seed + 1), options);
  const log = newLog();
  let edits = 0;
  let partitions = 0;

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
  }

  cluster.network.heal();
  const tookMs = cluster.runUntilConverged(limitMs);
  return { cluster, log, options, tookMs, edits, partitions };
}
