import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { mulberry32 } from "./helpers/prng";

describe("Cluster convergence", () => {
  it("counts a cluster of empty devices as converged straight away", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(1));
    expect(cluster.converged()).toBe(true);
    expect(cluster.runUntilConverged(1_000)).toBe(0);
  });

  it("counts a cluster of one device as converged", () => {
    const cluster = new Cluster(["solo"], mulberry32(1));
    cluster.peer("solo").add("milk");
    expect(cluster.converged()).toBe(true);
  });

  it("is not converged while one device has something the others lack", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(2));
    cluster.peer("a").add("milk");
    expect(cluster.converged()).toBe(false);
  });

  it("carries an item from one device to the others", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(3));
    cluster.peer("a").add("milk");
    const took = cluster.runUntilConverged(5_000);
    expect(took).toBeDefined();
    for (const peer of cluster.peers) {
      expect(peer.items().map((item) => item.text)).toEqual(["milk"]);
    }
  });

  it("merges different items added on different devices", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(4));
    cluster.peer("a").add("milk");
    cluster.peer("b").add("eggs");
    cluster.peer("c").add("bread");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    for (const peer of cluster.peers) {
      expect(peer.items().map((item) => item.text).sort()).toEqual(["bread", "eggs", "milk"]);
    }
  });

  it("converges within a few greeting intervals on a clean network", () => {
    const cluster = new Cluster(["a", "b", "c", "d"], mulberry32(5), { gossipEvery: 100 });
    cluster.peer("a").add("milk");
    const took = cluster.runUntilConverged(10_000);
    expect(took).toBeDefined();
    expect(took ?? Number.POSITIVE_INFINITY).toBeLessThan(2_000);
  });

  it("returns the time it took, and the clock really moved that far", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(6));
    cluster.peer("a").add("milk");
    const took = cluster.runUntilConverged(5_000);
    expect(cluster.network.now).toBe(took);
  });

  it("stays converged as more time passes", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(7), { dropRate: 0.3, duplicateRate: 0.3, maxDelay: 80 });
    cluster.peer("a").add("milk");
    cluster.peer("c").add("eggs");
    expect(cluster.runUntilConverged(20_000)).toBeDefined();
    const digest = cluster.peer("a").digest();
    for (let i = 0; i < 50; i++) {
      cluster.run(100);
      expect(cluster.converged()).toBe(true);
      expect(cluster.peer("b").digest()).toBe(digest);
    }
  });

  it("gives up and says so when the devices cannot reach each other", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(8));
    cluster.network.partition([["a"], ["b"]]);
    cluster.peer("a").add("milk");
    expect(cluster.runUntilConverged(3_000)).toBeUndefined();
    expect(cluster.converged()).toBe(false);
    expect(cluster.network.now).toBe(3_000);
    expect(cluster.peer("b").items()).toEqual([]);
  });

  it("converges once the partition heals", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(9));
    cluster.network.partition([["a"], ["b"]]);
    cluster.peer("a").add("milk");
    cluster.run(1_000);
    expect(cluster.converged()).toBe(false);
    cluster.network.heal();
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    expect(cluster.peer("b").items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("rejects a time limit that makes no sense", () => {
    const cluster = new Cluster(["a"], mulberry32(1));
    expect(() => cluster.runUntilConverged(-5)).toThrow(RangeError);
    expect(() => cluster.runUntilConverged(2.5)).toThrow(RangeError);
  });
});
