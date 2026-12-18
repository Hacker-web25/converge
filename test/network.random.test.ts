import { describe, expect, it } from "vitest";
import { SimNetwork } from "../src/index";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const NODES = ["a", "b", "c", "d"];
const SEEDS = 100;

interface Delivery {
  readonly at: number;
  readonly from: string;
  readonly to: string;
  readonly message: number;
}

/**
 * Four nodes send numbered messages to random targets through a network with
 * every fault switched on, while a partition comes and goes. A pair of
 * generators is used: one for the traffic and one inside the network.
 */
function simulate(seed: number) {
  const traffic = mulberry32(seed);
  const network = new SimNetwork<number>(mulberry32(seed + 1_000), {
    dropRate: 0.2,
    duplicateRate: 0.2,
    minDelay: 1,
    maxDelay: 80,
  });
  const deliveries: Delivery[] = [];
  const crossedPartition: Delivery[] = [];
  const sentAt = new Map<number, number>();
  for (const id of NODES) {
    network.register(id, (from, message) => {
      const delivery = { at: network.now, from, to: id, message };
      deliveries.push(delivery);
      if (!network.connected(from, id)) crossedPartition.push(delivery);
    });
  }

  let nextMessage = 0;
  const balanceBroken: number[] = [];
  for (let step = 0; step < 150; step++) {
    if (step % 30 === 10) network.partition([["a", "b"], ["c", "d"]]);
    if (step % 30 === 20) network.heal();
    for (let i = 0; i < 3; i++) {
      const from = pick(traffic, NODES);
      const to = pick(traffic, NODES.filter((id) => id !== from));
      sentAt.set(nextMessage, network.now);
      network.send(from, to, nextMessage++);
    }
    network.advance(1 + randomInt(traffic, 20));
    const { sent, delivered, dropped, duplicated, blocked } = network.stats;
    if (sent + duplicated !== delivered + dropped + blocked + network.pending) {
      balanceBroken.push(step);
    }
  }
  network.advance(1_000);
  return { network, deliveries, crossedPartition, sentAt, balanceBroken };
}

describe("SimNetwork under every fault at once", () => {
  it(`repeats exactly for the same seed, over ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const first = simulate(seed);
      const second = simulate(seed);
      expect(second.deliveries, `seed ${seed}`).toEqual(first.deliveries);
      expect(second.network.stats, `seed ${seed}`).toEqual(first.network.stats);
    }
  });

  it("gives different runs for different seeds", () => {
    const traces = new Set<string>();
    for (let seed = 0; seed < 20; seed++) traces.add(JSON.stringify(simulate(seed).deliveries));
    expect(traces.size).toBe(20);
  });

  it(`balances sent, duplicated, delivered, dropped, blocked and in flight at every step, over ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      expect(simulate(seed).balanceBroken, `seed ${seed}`).toEqual([]);
    }
  });

  it("ends with nothing in flight once the clock has run far enough", () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { network } = simulate(seed);
      expect(network.pending, `seed ${seed}`).toBe(0);
      const { sent, delivered, dropped, duplicated, blocked } = network.stats;
      expect(sent + duplicated, `seed ${seed}`).toBe(delivered + dropped + blocked);
    }
  });

  it(`never delivers across a partition, over ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      expect(simulate(seed).crossedPartition, `seed ${seed}`).toEqual([]);
    }
  });

  it(`never delivers a message before it could have arrived, over ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { deliveries, sentAt } = simulate(seed);
      for (const { at, message } of deliveries) {
        expect(at, `seed ${seed}, message ${message}`).toBeGreaterThanOrEqual(
          (sentAt.get(message) ?? Number.POSITIVE_INFINITY) + 1,
        );
      }
    }
  });

  it("really exercises every fault", () => {
    let total = { dropped: 0, duplicated: 0, blocked: 0, delivered: 0 };
    for (let seed = 0; seed < SEEDS; seed++) {
      const { dropped, duplicated, blocked, delivered } = simulate(seed).network.stats;
      total = {
        dropped: total.dropped + dropped,
        duplicated: total.duplicated + duplicated,
        blocked: total.blocked + blocked,
        delivered: total.delivered + delivered,
      };
    }
    expect(total.dropped).toBeGreaterThan(1_000);
    expect(total.duplicated).toBeGreaterThan(1_000);
    expect(total.blocked).toBeGreaterThan(1_000);
    expect(total.delivered).toBeGreaterThan(10_000);
  });
});
