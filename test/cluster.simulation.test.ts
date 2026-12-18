import { describe, expect, it } from "vitest";
import { simulateCluster } from "./helpers/cluster-sim";

const SEEDS = 200;
/** Simulating 200 histories takes a few seconds, so allow far more than the 5 s default. */
const SLOW_TEST_MS = 60_000;

describe("cluster simulation: random edits, partitions, bad networks and skewed clocks", () => {
  it(`every device ends up with the same checklist after the network heals, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { cluster, tookMs } = simulateCluster(seed);
      expect(tookMs, `seed ${seed}: did not converge`).toBeDefined();

      const first = cluster.peers[0];
      for (const peer of cluster.peers) {
        expect(peer.state, `seed ${seed}: ${peer.id} differs`).toEqual(first?.state);
        expect(peer.items(), `seed ${seed}: ${peer.id} shows a different list`).toEqual(
          first?.items(),
        );
      }
    }
  }, SLOW_TEST_MS);

  it("stays in agreement as more time passes", () => {
    for (let seed = 0; seed < 50; seed++) {
      const { cluster } = simulateCluster(seed);
      const digest = cluster.peers[0]?.digest();
      for (let i = 0; i < 20; i++) {
        cluster.run(137);
        expect(
          cluster.peers.every((peer) => peer.digest() === digest),
          `seed ${seed}`,
        ).toBe(true);
      }
    }
  });

  it("repeats exactly for the same seed", () => {
    for (let seed = 0; seed < 20; seed++) {
      const first = simulateCluster(seed);
      const second = simulateCluster(seed);
      expect(second.tookMs, `seed ${seed}`).toBe(first.tookMs);
      expect(second.cluster.network.stats, `seed ${seed}`).toEqual(first.cluster.network.stats);
      expect(second.cluster.peers[0]?.state, `seed ${seed}`).toEqual(first.cluster.peers[0]?.state);
    }
  });

  it("the histories really exercise edits, partitions, loss, duplicates and removals", () => {
    let withPartitions = 0;
    let withLoss = 0;
    let withDuplicates = 0;
    let withBlocked = 0;
    let withHiddenItems = 0;
    let withVisibleItems = 0;
    let totalEdits = 0;
    for (let seed = 0; seed < SEEDS; seed++) {
      const { cluster, edits, partitions } = simulateCluster(seed);
      const stats = cluster.network.stats;
      const peer = cluster.peers[0];
      if (partitions > 0) withPartitions++;
      if (stats.dropped > 0) withLoss++;
      if (stats.duplicated > 0) withDuplicates++;
      if (stats.blocked > 0) withBlocked++;
      if (peer && peer.state.fields.size > peer.items().length) withHiddenItems++;
      if (peer && peer.items().length > 0) withVisibleItems++;
      totalEdits += edits;
    }
    expect(withPartitions).toBeGreaterThan(SEEDS * 0.8);
    expect(withLoss).toBeGreaterThan(SEEDS / 2);
    expect(withDuplicates).toBeGreaterThan(SEEDS / 2);
    expect(withBlocked).toBeGreaterThan(SEEDS / 2);
    expect(withHiddenItems).toBeGreaterThan(SEEDS / 4);
    expect(withVisibleItems).toBeGreaterThan(SEEDS / 2);
    expect(totalEdits).toBeGreaterThan(SEEDS * 50);
  }, SLOW_TEST_MS);
});
