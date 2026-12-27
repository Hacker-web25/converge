import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { MemoryStore } from "../src/store";
import { mulberry32 } from "./helpers/prng";

const HOUR = 3_600_000;
const CALM = { gossipEvery: 50, minDelay: 1, maxDelay: 5 };

describe("Cluster maxDrift", () => {
  it("lets every device take in every stamp when no limit is given, however far ahead", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(1), { ...CALM, skews: { a: 400 * 24 * HOUR } });
    cluster.peer("a").add("milk");
    cluster.peer("b").add("eggs");
    expect(cluster.runUntilConverged(60_000)).toBeDefined();
    expect(cluster.refusals).toEqual([]);
    expect(cluster.refusedBy).toEqual([]);
  });

  it("gives every device's clock the limit", () => {
    const cluster = new Cluster(["a", "b", "c"], mulberry32(1), { ...CALM, maxDrift: 12_345 });
    expect(cluster.peers.map((peer) => peer.clock.maxDrift)).toEqual([12_345, 12_345, 12_345]);
  });

  it("refuses a bad limit the way a clock does", () => {
    expect(() => new Cluster(["a"], mulberry32(1), { maxDrift: -1 })).toThrow(RangeError);
  });

  it("writes down who refused whom, and by how much", () => {
    const cluster = new Cluster(["fast", "home"], mulberry32(1), { ...CALM, skews: { fast: HOUR }, maxDrift: 60_000 });
    cluster.peer("fast").add("milk");
    cluster.run(1_000);
    expect(cluster.refusals.length).toBeGreaterThan(0);
    const first = cluster.refusals[0]!;
    expect(first.at).toBe("home");
    expect(first.from).toBe("fast");
    expect(first.limit).toBe(60_000);
    // The stamp was made at virtual time 0 by a clock an hour fast; it is read some milliseconds later.
    expect(first.aheadBy).toBeLessThanOrEqual(HOUR);
    expect(first.aheadBy).toBeGreaterThan(HOUR - 1_000);
  });

  it("writes down who was told, and by whom", () => {
    const cluster = new Cluster(["fast", "home"], mulberry32(1), { ...CALM, skews: { fast: HOUR }, maxDrift: 60_000 });
    cluster.peer("fast").add("milk");
    cluster.run(1_000);
    expect(cluster.refusedBy.length).toBeGreaterThan(0);
    const told = cluster.refusedBy[0]!;
    expect([told.device, told.by, told.limit]).toEqual(["fast", "home", 60_000]);
    expect(told.aheadBy).toBeLessThanOrEqual(HOUR);
    expect(told.aheadBy).toBeGreaterThan(HOUR - 1_000);
  });

  it("counts the refused messages in the traffic by kind", () => {
    const cluster = new Cluster(["fast", "home"], mulberry32(1), { ...CALM, skews: { fast: HOUR }, maxDrift: 60_000 });
    cluster.peer("fast").add("milk");
    cluster.run(1_000);
    expect(cluster.sentByKind.refused).toBe(cluster.refusals.length);
  });

  it("still calls the hooks it was given in peer settings", () => {
    const seen: string[] = [];
    const cluster = new Cluster(["fast", "home"], mulberry32(1), {
      ...CALM,
      skews: { fast: HOUR },
      maxDrift: 60_000,
      peer: { onRefuse: (r) => seen.push(`refused ${r.from}`), onRefusedBy: (r) => seen.push(`told by ${r.by}`) },
    });
    cluster.peer("fast").add("milk");
    cluster.run(1_000);
    expect(seen).toContain("refused fast");
    expect(seen).toContain("told by home");
  });

  it("gives a restarted device the same limit", () => {
    const stores = new Map<string, MemoryStore[]>();
    const cluster = new Cluster(["a", "b"], mulberry32(1), {
      ...CALM,
      maxDrift: 5_000,
      storage: (id) => {
        const copies = [new MemoryStore()];
        stores.set(id, copies);
        return copies;
      },
    });
    cluster.peer("a").add("milk");
    const revived = cluster.restart("a", 1_000);
    expect(revived.clock.maxDrift).toBe(5_000);
    expect(revived.items().map((item) => item.text)).toEqual(["milk"]);
  });
});
