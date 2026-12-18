import { describe, expect, it } from "vitest";
import { Cluster } from "../src/cluster";
import { mulberry32 } from "./helpers/prng";

describe("Cluster", () => {
  it("creates one empty peer per name, in the order given", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(1));
    expect(cluster.peers.map((peer) => peer.id)).toEqual(["a", "b", "c"]);
    for (const peer of cluster.peers) expect(peer.items()).toEqual([]);
  });

  it("finds a peer by name and refuses an unknown one", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1));
    expect(cluster.peer("b").id).toBe("b");
    expect(() => cluster.peer("zzz")).toThrow("unknown node: zzz");
  });

  it("refuses the same name twice", () => {
    expect(() => new Cluster(["a", "a"], mulberry32(1))).toThrow("node already registered: a");
  });

  it("moves virtual time forward by exactly what run is given", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1));
    cluster.run(250);
    expect(cluster.network.now).toBe(250);
    cluster.run(7);
    expect(cluster.network.now).toBe(257);
  });

  it("runs for a time that is not a multiple of the step", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1), { tickMs: 10 });
    cluster.run(33);
    expect(cluster.network.now).toBe(33);
  });

  it("gives each device a wall clock that follows virtual time, plus its skew", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1), {
      startWall: 1_000_000,
      skews: { a: 0, b: -4_000 },
    });
    cluster.run(500);
    expect(cluster.peer("a").clock.tick().wall).toBe(1_000_500);
    expect(cluster.peer("b").clock.tick().wall).toBe(996_500);
  });

  it("makes the peers greet each other over time", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(2), { gossipEvery: 100 });
    cluster.run(1_000);
    // Three peers, about one greeting per 100 ms each: roughly 30 messages in a second.
    const { sent } = cluster.network.stats;
    expect(sent).toBeGreaterThan(15);
    expect(sent).toBeLessThan(60);
  });

  it("greets about as often as asked", () => {
    const slow = new Cluster(["a", "b"], mulberry32(3), { gossipEvery: 500 });
    const fast = new Cluster(["a", "b"], mulberry32(3), { gossipEvery: 50 });
    slow.run(10_000);
    fast.run(10_000);
    expect(fast.network.stats.sent).toBeGreaterThan(slow.network.stats.sent * 5);
  });

  it("sends nothing when there is only one peer", () => {
    const cluster = new Cluster(["solo"], mulberry32(4));
    cluster.peer("solo").add("milk");
    cluster.run(2_000);
    expect(cluster.network.stats.sent).toBe(0);
  });

  it("repeats exactly for the same seed", () => {
    const makeRun = () => {
      const cluster = new Cluster(["a", "b", "c"], mulberry32(5), {
        dropRate: 0.2,
        duplicateRate: 0.2,
        minDelay: 1,
        maxDelay: 60,
      });
      cluster.peer("a").add("milk");
      cluster.peer("b").add("eggs");
      cluster.run(2_000);
      return { stats: cluster.network.stats, digests: cluster.peers.map((peer) => peer.digest()) };
    };
    expect(makeRun()).toEqual(makeRun());
  });

  it("rejects settings that make no sense", () => {
    const random = mulberry32(1);
    expect(() => new Cluster(["a"], random, { gossipEvery: 0 })).toThrow(RangeError);
    expect(() => new Cluster(["a"], random, { tickMs: 0 })).toThrow(RangeError);
    expect(() => new Cluster(["a"], random).run(-1)).toThrow(RangeError);
    expect(() => new Cluster(["a"], random).run(1.5)).toThrow(RangeError);
  });
});
