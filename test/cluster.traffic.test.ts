import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { simulateCluster } from "./helpers/cluster-sim";
import { mulberry32 } from "./helpers/prng";

const SLOW_TEST_MS = 60_000;

describe("sync traffic", () => {
  it("starts with no messages of any kind", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1));
    expect(cluster.sentByKind).toEqual({ hello: 0, state: 0, summary: 0, slice: 0, refused: 0, cleared: 0, roster: 0 });
  });

  it("counts every message the peers send, and the kinds add up to the network's total", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(2), { dropRate: 0.3, duplicateRate: 0.3 });
    cluster.peer("a").add("milk");
    cluster.run(3_000);
    const { hello, state } = cluster.sentByKind;
    expect(hello).toBeGreaterThan(0);
    expect(state).toBeGreaterThan(0);
    // Duplicates are copies made by the network, not extra sends by a peer.
    expect(hello + state).toBe(cluster.network.stats.sent);
  });

  it("sends no whole states at all while nothing differs", () => {
    const cluster = new Cluster(["a", "b", "c", "d"], mulberry32(3));
    cluster.run(5_000);
    expect(cluster.sentByKind.state).toBe(0);
    expect(cluster.sentByKind.hello).toBeGreaterThan(100);
  });

  it("needs only a handful of whole states to bring four devices level on a clean network", () => {
    const cluster = new Cluster(["a", "b", "c", "d"], mulberry32(4), { gossipEvery: 100 });
    cluster.peer("a").add("milk");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    expect(cluster.sentByKind.state).toBeGreaterThan(0);
    expect(cluster.sentByKind.state).toBeLessThan(25);
  });

  it("stops sending whole states once the devices agree, however long it keeps running", () => {
    const cluster = new Cluster(["a", "b", "c", "d"], mulberry32(5), { gossipEvery: 100 });
    cluster.peer("a").add("milk");
    cluster.peer("c").add("eggs");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    // Let anything already on its way land, then watch.
    cluster.run(1_000);
    const statesBefore = cluster.sentByKind.state;
    const hellosBefore = cluster.sentByKind.hello;
    cluster.run(20_000);
    expect(cluster.sentByKind.state).toBe(statesBefore);
    expect(cluster.sentByKind.hello).toBeGreaterThan(hellosBefore + 300);
  });

  it(
    "sends no whole states once converged, with loss, duplicates and reordering, over 100 seeds",
    () => {
      for (let seed = 0; seed < 100; seed++) {
        const { cluster, tookMs } = simulateCluster(seed);
        expect(tookMs, `seed ${seed}`).toBeDefined();
        cluster.run(1_000);
        const before = cluster.sentByKind.state;
        cluster.run(5_000);
        expect(cluster.sentByKind.state, `seed ${seed}`).toBe(before);
      }
    },
    SLOW_TEST_MS,
  );

  it("falls back to whole states as soon as someone edits, and settles again afterwards", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(6), { gossipEvery: 100 });
    expect(cluster.runUntilConverged(1_000)).toBe(0);
    cluster.run(2_000);
    expect(cluster.sentByKind.state).toBe(0);

    cluster.peer("b").add("milk");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    cluster.run(1_000);
    const afterEdit = cluster.sentByKind.state;
    expect(afterEdit).toBeGreaterThan(0);
    cluster.run(10_000);
    expect(cluster.sentByKind.state).toBe(afterEdit);
  });
});
