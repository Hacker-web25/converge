import { describe, expect, it } from "vitest";
import { SimNetwork, type NetworkOptions } from "../src/network";
import { mulberry32 } from "./helpers/prng";

function run(count: number, seed: number, options: NetworkOptions) {
  const network = new SimNetwork<number>(mulberry32(seed), options);
  const arrived: number[] = [];
  network.register("a", () => {});
  network.register("b", (_from, n) => arrived.push(n));
  for (let n = 0; n < count; n++) network.send("a", "b", n);
  network.advance(10_000);
  return { network, arrived };
}

/** How many times each message number arrived. */
function copies(arrived: number[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const n of arrived) counts.set(n, (counts.get(n) ?? 0) + 1);
  return counts;
}

describe("SimNetwork duplicates", () => {
  it("never duplicates by default", () => {
    const { network, arrived } = run(500, 1, {});
    expect(arrived).toHaveLength(500);
    expect(network.stats.duplicated).toBe(0);
  });

  it("delivers every message exactly twice with a duplicate rate of 1", () => {
    const { network, arrived } = run(300, 2, { duplicateRate: 1, minDelay: 1, maxDelay: 30 });
    expect(arrived).toHaveLength(600);
    for (const count of copies(arrived).values()) expect(count).toBe(2);
    expect(network.stats.duplicated).toBe(300);
  });

  it("duplicates about the requested share of messages", () => {
    const { network } = run(4_000, 3, { duplicateRate: 0.25 });
    expect(Math.abs(network.stats.duplicated / 4_000 - 0.25)).toBeLessThan(0.03);
  });

  it("never delivers more than two copies of a message", () => {
    const { arrived } = run(2_000, 4, { duplicateRate: 0.5, minDelay: 1, maxDelay: 50 });
    for (const count of copies(arrived).values()) expect(count).toBeLessThanOrEqual(2);
  });

  it("gives the copy its own delay, so it can arrive after other messages", () => {
    const { arrived } = run(200, 5, { duplicateRate: 1, minDelay: 1, maxDelay: 100 });
    const firstSeen = new Set<number>();
    let copyArrivedLate = false;
    for (const n of arrived) {
      if (firstSeen.has(n)) {
        // This is the second copy. A later message has already arrived first.
        if ([...firstSeen].some((seen) => seen > n)) copyArrivedLate = true;
      }
      firstSeen.add(n);
    }
    expect(copyArrivedLate).toBe(true);
  });

  it("does not duplicate a message that was dropped", () => {
    const { network, arrived } = run(500, 6, { dropRate: 1, duplicateRate: 1 });
    expect(arrived).toEqual([]);
    expect(network.stats.duplicated).toBe(0);
  });

  it("accounts for every copy: sent + duplicated = delivered + dropped + in flight", () => {
    const network = new SimNetwork<number>(mulberry32(7), {
      dropRate: 0.3,
      duplicateRate: 0.4,
      minDelay: 5,
      maxDelay: 60,
    });
    network.register("a", () => {});
    network.register("b", () => {});
    for (let n = 0; n < 300; n++) network.send("a", "b", n);
    for (let step = 0; step < 12; step++) {
      network.advance(9);
      const { sent, delivered, dropped, duplicated } = network.stats;
      expect(sent + duplicated).toBe(delivered + dropped + network.pending);
    }
  });

  it("rejects duplicate rates outside 0 to 1", () => {
    const random = mulberry32(1);
    expect(() => new SimNetwork(random, { duplicateRate: -0.1 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { duplicateRate: 1.1 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { duplicateRate: Number.NaN })).toThrow(RangeError);
  });
});
