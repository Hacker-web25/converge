import { describe, expect, it } from "vitest";
import { SimNetwork } from "../src/network";
import { mulberry32 } from "./helpers/prng";

/** A network with nodes a, b, c and d that record what they receive. */
function setup(options = {}) {
  const network = new SimNetwork<string>(mulberry32(1), options);
  const received: Record<string, string[]> = { a: [], b: [], c: [], d: [] };
  for (const id of ["a", "b", "c", "d"]) {
    network.register(id, (from, message) => received[id]?.push(`${from}:${message}`));
  }
  return { network, received };
}

describe("SimNetwork partitions", () => {
  it("connects every node to every other by default", () => {
    const { network } = setup();
    expect(network.connected("a", "d")).toBe(true);
    expect(network.connected("b", "c")).toBe(true);
  });

  it("blocks messages between groups and allows them inside a group", () => {
    const { network, received } = setup();
    network.partition([["a", "b"], ["c", "d"]]);
    network.send("a", "b", "inside");
    network.send("a", "c", "across");
    network.send("d", "c", "inside");
    network.send("d", "a", "across");
    network.advance(10);
    expect(received.b).toEqual(["a:inside"]);
    expect(received.c).toEqual(["d:inside"]);
    expect(received.a).toEqual([]);
    expect(received.d).toEqual([]);
  });

  it("reports which pairs are connected", () => {
    const { network } = setup();
    network.partition([["a", "b"], ["c"]]);
    expect(network.connected("a", "b")).toBe(true);
    expect(network.connected("a", "c")).toBe(false);
    expect(network.connected("c", "a")).toBe(false);
  });

  it("keeps nodes that are not listed together, apart from the listed groups", () => {
    const { network } = setup();
    network.partition([["a"]]);
    expect(network.connected("b", "c")).toBe(true);
    expect(network.connected("c", "d")).toBe(true);
    expect(network.connected("a", "b")).toBe(false);
  });

  it("loses messages that were already on their way when the partition started", () => {
    const { network, received } = setup({ minDelay: 50, maxDelay: 50 });
    network.send("a", "c", "in flight");
    network.advance(20);
    network.partition([["a", "b"], ["c", "d"]]);
    network.advance(100);
    expect(received.c).toEqual([]);
    expect(network.stats.blocked).toBe(1);
    expect(network.pending).toBe(0);
  });

  it("delivers a message in flight if the partition is healed before it is due", () => {
    const { network, received } = setup({ minDelay: 50, maxDelay: 50 });
    network.partition([["a"], ["b", "c", "d"]]);
    network.advance(10);
    network.heal();
    network.send("a", "b", "after heal");
    network.advance(100);
    expect(received.b).toEqual(["a:after heal"]);
  });

  it("does not bring back messages sent during the partition once it heals", () => {
    const { network, received } = setup();
    network.partition([["a"], ["b", "c", "d"]]);
    network.send("a", "b", "lost for good");
    network.advance(10);
    network.heal();
    network.advance(1_000);
    expect(received.b).toEqual([]);
    network.send("a", "b", "new");
    network.advance(10);
    expect(received.b).toEqual(["a:new"]);
  });

  it("loses a message sent during a partition even when the partition ends before it was due", () => {
    const { network, received } = setup({ minDelay: 50, maxDelay: 50 });
    network.partition([["a"], ["b", "c", "d"]]);
    network.send("a", "b", "sent while cut off");
    // The network knows at once that it cannot get through: nothing is left in flight.
    expect(network.stats.blocked).toBe(1);
    expect(network.pending).toBe(0);
    network.advance(10);
    network.heal();
    network.advance(1_000);
    expect(received.b).toEqual([]);
    expect(network.stats.delivered).toBe(0);
  });

  it("heal makes every pair connected again", () => {
    const { network } = setup();
    network.partition([["a"], ["b"], ["c"], ["d"]]);
    network.heal();
    for (const x of ["a", "b", "c", "d"]) {
      for (const y of ["a", "b", "c", "d"]) expect(network.connected(x, y)).toBe(true);
    }
  });

  it("replaces an earlier partition instead of adding to it", () => {
    const { network } = setup();
    network.partition([["a"], ["b", "c", "d"]]);
    network.partition([["c"], ["a", "b", "d"]]);
    expect(network.connected("a", "b")).toBe(true);
    expect(network.connected("c", "b")).toBe(false);
  });

  it("an empty partition changes nothing", () => {
    const { network } = setup();
    network.partition([]);
    expect(network.connected("a", "d")).toBe(true);
  });

  it("rejects a node in two groups and a node that does not exist", () => {
    const { network } = setup();
    expect(() => network.partition([["a", "b"], ["b", "c"]])).toThrow("node is in two groups: b");
    expect(() => network.partition([["a", "ghost"]])).toThrow("unknown node: ghost");
  });

  it("counts blocked messages, and the totals still add up with every fault on", () => {
    const { network } = setup({ dropRate: 0.2, duplicateRate: 0.3, minDelay: 5, maxDelay: 40 });
    for (let round = 0; round < 40; round++) {
      if (round === 10) network.partition([["a", "b"], ["c", "d"]]);
      if (round === 25) network.heal();
      for (const [from, to] of [["a", "b"], ["a", "c"], ["d", "b"], ["c", "d"]] as const) {
        network.send(from, to, `m${round}`);
      }
      network.advance(7);
      const { sent, delivered, dropped, duplicated, blocked } = network.stats;
      expect(sent + duplicated).toBe(delivered + dropped + blocked + network.pending);
    }
    expect(network.stats.blocked).toBeGreaterThan(0);
  });
});
