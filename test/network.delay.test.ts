import { describe, expect, it } from "vitest";
import { SimNetwork } from "../src/network";
import { mulberry32 } from "./helpers/prng";

interface Arrival {
  readonly n: number;
  readonly sentAt: number;
  readonly arrivedAt: number;
}

/** Send `count` numbered messages from a to b at time 0 and record when each arrives. */
function sendBurst(count: number, seed: number, minDelay: number, maxDelay: number): Arrival[] {
  const network = new SimNetwork<number>(mulberry32(seed), { minDelay, maxDelay });
  const arrivals: Arrival[] = [];
  network.register("a", () => {});
  network.register("b", (_from, n) => arrivals.push({ n, sentAt: 0, arrivedAt: network.now }));
  for (let n = 0; n < count; n++) network.send("a", "b", n);
  network.advance(maxDelay);
  return arrivals;
}

describe("SimNetwork delays", () => {
  it("delivers every message within the delay range", () => {
    const arrivals = sendBurst(200, 1, 5, 50);
    expect(arrivals).toHaveLength(200);
    for (const { sentAt, arrivedAt } of arrivals) {
      expect(arrivedAt - sentAt).toBeGreaterThanOrEqual(5);
      expect(arrivedAt - sentAt).toBeLessThanOrEqual(50);
    }
  });

  it("uses the whole range, not just one end of it", () => {
    const delays = new Set(sendBurst(500, 2, 5, 50).map((a) => a.arrivedAt));
    expect(Math.min(...delays)).toBeLessThanOrEqual(8);
    expect(Math.max(...delays)).toBeGreaterThanOrEqual(47);
    expect(delays.size).toBeGreaterThan(30);
  });

  it("reaches both ends of a narrow range and nothing outside it", () => {
    const delays = new Set(sendBurst(300, 11, 3, 6).map((a) => a.arrivedAt));
    expect(delays).toEqual(new Set([3, 4, 5, 6]));
  });

  it("lets a later message overtake an earlier one", () => {
    const order = sendBurst(50, 3, 1, 100).map((a) => a.n);
    const sentOrder = [...order].sort((x, y) => x - y);
    expect(order).not.toEqual(sentOrder);
    // But nothing is lost.
    expect([...order].sort((x, y) => x - y)).toEqual(sentOrder);
    expect(sentOrder).toHaveLength(50);
  });

  it("keeps send order when every message has the same delay", () => {
    const order = sendBurst(100, 4, 7, 7).map((a) => a.n);
    expect(order).toEqual(Array.from({ length: 100 }, (_, n) => n));
  });

  it("keeps send order among messages that happen to be due at the same moment", () => {
    const arrivals = sendBurst(300, 5, 1, 4);
    for (let i = 1; i < arrivals.length; i++) {
      const previous = arrivals[i - 1];
      const current = arrivals[i];
      if (previous && current && previous.arrivedAt === current.arrivedAt) {
        expect(current.n).toBeGreaterThan(previous.n);
      }
    }
  });

  it("shows each handler the time the message was due, not the end of the advance", () => {
    const arrivals = sendBurst(50, 6, 1, 100);
    const times = arrivals.map((a) => a.arrivedAt);
    expect(new Set(times).size).toBeGreaterThan(5);
    expect(times).toEqual([...times].sort((x, y) => x - y));
  });

  it("times a reply from the moment the original arrived", () => {
    const network = new SimNetwork<string>(mulberry32(7), { minDelay: 10, maxDelay: 10 });
    let replyArrivedAt = -1;
    network.register("a", () => {
      replyArrivedAt = network.now;
    });
    network.register("b", () => network.send("b", "a", "pong"));
    network.send("a", "b", "ping");
    network.advance(1_000);
    expect(replyArrivedAt).toBe(20);
  });

  it("repeats exactly with the same seed and differs with another", () => {
    const first = sendBurst(100, 8, 1, 100).map((a) => a.n);
    expect(sendBurst(100, 8, 1, 100).map((a) => a.n)).toEqual(first);
    expect(sendBurst(100, 9, 1, 100).map((a) => a.n)).not.toEqual(first);
  });

  it("rejects delay ranges that make no sense", () => {
    const random = mulberry32(1);
    expect(() => new SimNetwork(random, { minDelay: 0 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { minDelay: 1.5 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { minDelay: 10, maxDelay: 5 })).toThrow(RangeError);
    expect(() => new SimNetwork(random, { maxDelay: 0 })).toThrow(RangeError);
  });

  it("uses a fixed delay when only minDelay is given", () => {
    const arrivals = sendBurst(20, 10, 12, 12);
    expect(new Set(arrivals.map((a) => a.arrivedAt))).toEqual(new Set([12]));
  });
});
