import { describe, expect, it } from "vitest";
import { Cluster, MemoryStore } from "../src/index";
import { listOf } from "./helpers/lists";
import { mulberry32 } from "./helpers/prng";

describe("Cluster peer options", () => {
  it("leave devices as they were when none are given", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1));
    cluster.peer("a").state = listOf(200, "a").state;
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    // a list of 200 is compared group by group by default
    expect(cluster.sentByKind.summary).toBeGreaterThan(0);
    expect(cluster.sentByKind.slice).toBeGreaterThan(0);
  });

  it("give every device the same settings", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(2), { peer: { wholeStateUpTo: 10_000 } });
    cluster.peer("a").state = listOf(200, "a").state;
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    // with the limit that high every list is sent whole, so nobody sends a summary or a slice
    expect(cluster.sentByKind.summary).toBe(0);
    expect(cluster.sentByKind.slice).toBe(0);
    expect(cluster.sentByKind.state).toBeGreaterThan(0);
  });

  it("give a device that is started again the same settings", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(3), {
      storage: () => [new MemoryStore()],
      peer: { wholeStateUpTo: 0 },
    });
    cluster.peer("a").add("milk");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    cluster.restart("a");
    cluster.restart("b");
    const summariesBefore = cluster.sentByKind.summary;
    cluster.peer("a").add("eggs");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    // a limit of 0 means even a short list is compared group by group
    expect(cluster.sentByKind.summary).toBeGreaterThan(summariesBefore);
  });

  it("are checked when the cluster is made", () => {
    expect(() => new Cluster(["a"], mulberry32(4), { peer: { pieceSize: 0 } })).toThrow(RangeError);
    expect(() => new Cluster(["a"], mulberry32(4), { peer: { wholeStateUpTo: -1 } })).toThrow(RangeError);
  });
});
