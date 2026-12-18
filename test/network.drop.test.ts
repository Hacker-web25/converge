import { describe, expect, it } from "vitest";
import { SimNetwork, type NetworkOptions } from "../src/network";
import { mulberry32 } from "./helpers/prng";

/** Send `count` numbered messages from a to b, run long enough for all to arrive, and report. */
function run(count: number, seed: number, options: NetworkOptions) {
  const network = new SimNetwork<number>(mulberry32(seed), options);
  const arrived: number[] = [];
  network.register("a", () => {});
  network.register("b", (_from, n) => arrived.push(n));
  for (let n = 0; n < count; n++) network.send("a", "b", n);
  network.advance(10_000);
  return { network, arrived };
}

describe("SimNetwork drops", () => {
  it("loses nothing by default", () => {
    const { network, arrived } = run(500, 1, {});
    expect(arrived).toHaveLength(500);
    expect(network.stats).toEqual({ sent: 500, delivered: 500, dropped: 0, duplicated: 0, blocked: 0 });
  });

  it("loses nothing with a drop rate of 0", () => {
    const { arrived } = run(500, 2, { dropRate: 0 });
    expect(arrived).toHaveLength(500);
  });

  it("loses everything with a drop rate of 1", () => {
    const { network, arrived } = run(500, 3, { dropRate: 1 });
    expect(arrived).toEqual([]);
    expect(network.stats).toEqual({ sent: 500, delivered: 0, dropped: 500, duplicated: 0, blocked: 0 });
  });

  it("loses about the requested share of messages", () => {
    for (const [seed, rate] of [
      [4, 0.1],
      [5, 0.5],
      [6, 0.9],
    ] as const) {
      const { network } = run(4_000, seed, { dropRate: rate });
      const share = network.stats.dropped / 4_000;
      expect(Math.abs(share - rate), `rate ${rate}`).toBeLessThan(0.03);
    }
  });

  it("drops at random positions, not just the first or last ones", () => {
    const { arrived } = run(1_000, 7, { dropRate: 0.5 });
    expect(arrived.some((n) => n < 100)).toBe(true);
    expect(arrived.some((n) => n >= 900)).toBe(true);
    const missing = Array.from({ length: 1_000 }, (_, n) => n).filter((n) => !arrived.includes(n));
    expect(missing.some((n) => n < 100)).toBe(true);
    expect(missing.some((n) => n >= 900)).toBe(true);
  });

  it("never delivers a message it dropped, however long it waits", () => {
    const { network, arrived } = run(1_000, 8, { dropRate: 0.5 });
    const before = arrived.length;
    network.advance(100_000);
    expect(arrived).toHaveLength(before);
    expect(new Set(arrived).size).toBe(arrived.length);
  });

  it("accounts for every message: sent = delivered + dropped + still in flight", () => {
    const network = new SimNetwork<number>(mulberry32(9), { dropRate: 0.4, minDelay: 5, maxDelay: 50 });
    network.register("a", () => {});
    network.register("b", () => {});
    for (let n = 0; n < 300; n++) network.send("a", "b", n);
    for (let step = 0; step < 10; step++) {
      network.advance(7);
      const { sent, delivered, dropped } = network.stats;
      expect(sent).toBe(delivered + dropped + network.pending);
    }
  });

  it("reports stats as a copy that does not change afterwards", () => {
    const network = new SimNetwork<number>(mulberry32(10));
    network.register("a", () => {});
    network.register("b", () => {});
    const before = network.stats;
    network.send("a", "b", 1);
    expect(before.sent).toBe(0);
    expect(network.stats.sent).toBe(1);
  });

  it("rejects drop rates outside 0 to 1", () => {
    const random = mulberry32(1);
    expect(() => new SimNetwork(random, { dropRate: -0.1 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { dropRate: 1.1 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { dropRate: Number.NaN })).toThrow(RangeError);
  });
});
