import { describe, expect, it } from "vitest";
import { Cluster, type ClusterOptions } from "../src/index";
import { mulberry32 } from "./helpers/prng";

const IDS = ["a", "b", "c", "d"];
const SEEDS = 30;
const LIMIT_MS = 120_000;

/** Every device adds something at time 0, before any message is sent. */
function startingEdits(cluster: Cluster): void {
  const a = cluster.peer("a");
  const milk = a.add("milk");
  a.add("eggs");
  a.setDone(milk, true);
  cluster.peer("b").add("bread");
  cluster.peer("c").add("rice");
}

function settledCluster(seed: number, options: ClusterOptions) {
  const cluster = new Cluster(IDS, mulberry32(seed), { gossipEvery: 50, ...options });
  startingEdits(cluster);
  const took = cluster.runUntilConverged(LIMIT_MS);
  return { cluster, took };
}

const CASES: Record<string, ClusterOptions> = {
  "heavy message loss (60%)": { dropRate: 0.6, maxDelay: 20 },
  "every message delivered twice": { duplicateRate: 1, maxDelay: 20 },
  "wild reordering (1 to 500 ms)": { minDelay: 1, maxDelay: 500 },
  "loss, duplicates and reordering together": {
    dropRate: 0.4,
    duplicateRate: 0.4,
    minDelay: 1,
    maxDelay: 300,
  },
};

describe("convergence under network faults", () => {
  for (const [name, options] of Object.entries(CASES)) {
    it(`reaches the same list on every device with ${name}, for ${SEEDS} seeds`, () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { cluster, took } = settledCluster(seed, options);
        expect(took, `seed ${seed}: did not converge`).toBeDefined();
        const first = cluster.peers[0]?.items() ?? [];
        expect(first.map((item) => item.text).sort(), `seed ${seed}`).toEqual([
          "bread",
          "eggs",
          "milk",
          "rice",
        ]);
        for (const peer of cluster.peers) expect(peer.items(), `seed ${seed}`).toEqual(first);
      }
    });
  }

  it("ends in exactly the same state as a clean network: faults change the timing, not the outcome", () => {
    const clean = settledCluster(0, {}).cluster.peer("a").digest();
    for (const [name, options] of Object.entries(CASES)) {
      for (let seed = 0; seed < 10; seed++) {
        const { cluster } = settledCluster(seed, options);
        expect(cluster.peer("d").digest(), `${name}, seed ${seed}`).toBe(clean);
      }
    }
  });

  it("takes longer when the network is worse, but still gets there", () => {
    let cleanTotal = 0;
    let lossyTotal = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      cleanTotal += settledCluster(seed, {}).took ?? Number.NaN;
      lossyTotal += settledCluster(seed, { dropRate: 0.6, maxDelay: 20 }).took ?? Number.NaN;
    }
    expect(Number.isNaN(cleanTotal + lossyTotal)).toBe(false);
    expect(lossyTotal).toBeGreaterThan(cleanTotal);
  });

  it("keeps working when almost every message is lost", () => {
    const { took } = settledCluster(1, { dropRate: 0.95 });
    expect(took).toBeDefined();
  });

  it("makes no progress when every message is lost, and says so", () => {
    const cluster = new Cluster(IDS, mulberry32(2), { dropRate: 1 });
    startingEdits(cluster);
    expect(cluster.runUntilConverged(5_000)).toBeUndefined();
    expect(cluster.network.stats.delivered).toBe(0);
  });

  it("carries on correctly when edits keep arriving while the network misbehaves", () => {
    const cluster = new Cluster(IDS, mulberry32(3), {
      dropRate: 0.3,
      duplicateRate: 0.3,
      maxDelay: 200,
      gossipEvery: 50,
    });
    const id = cluster.peer("a").add("milk");
    cluster.run(300);
    cluster.peer("b").setText(id, "oat milk");
    cluster.run(300);
    cluster.peer("c").setDone(id, true);
    cluster.run(300);
    cluster.peer("d").remove(id);
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    for (const peer of cluster.peers) expect(peer.items()).toEqual([]);
  });
});
