import { describe, expect, it } from "vitest";
import {
  covers,
  dominates,
  emptyFrontier,
  frontierOf,
  mergeFrontiers,
  newestStamp,
  observe,
  sameFrontier,
  type Frontier,
} from "../src/frontier";
import type { Hlc } from "../src/hlc";
import { simulateChecklist } from "./helpers/checklist-sim";
import { mulberry32, pick } from "./helpers/prng";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

function frontierOfNodes(...stamps: Hlc[]): Frontier {
  return stamps.reduce(observe, emptyFrontier());
}

describe("covers", () => {
  const frontier = frontierOfNodes(stamp("phone", 1_000, 5));

  it("is true for the stamp held, and for any older one from the same device", () => {
    expect(covers(frontier, stamp("phone", 1_000, 5))).toBe(true);
    expect(covers(frontier, stamp("phone", 1_000, 4))).toBe(true);
    expect(covers(frontier, stamp("phone", 999, 99))).toBe(true);
  });

  it("is false for a newer stamp, by wall time or by counter", () => {
    expect(covers(frontier, stamp("phone", 1_000, 6))).toBe(false);
    expect(covers(frontier, stamp("phone", 1_001, 0))).toBe(false);
  });

  it("is false for a device the frontier has not heard of, however old its stamp", () => {
    expect(covers(frontier, stamp("laptop", 1, 0))).toBe(false);
    expect(covers(emptyFrontier(), stamp("phone", 0, 0))).toBe(false);
  });
});

describe("dominates and sameFrontier", () => {
  const small = frontierOfNodes(stamp("phone", 1_000), stamp("laptop", 2_000));
  const bigger = frontierOfNodes(stamp("phone", 1_500), stamp("laptop", 2_000), stamp("tablet", 10));

  it("everything dominates the empty frontier, and the empty frontier dominates only itself", () => {
    expect(dominates(small, emptyFrontier())).toBe(true);
    expect(dominates(emptyFrontier(), emptyFrontier())).toBe(true);
    expect(dominates(emptyFrontier(), small)).toBe(false);
  });

  it("a frontier with newer stamps and more devices dominates the smaller one, and not the other way", () => {
    expect(dominates(bigger, small)).toBe(true);
    expect(dominates(small, bigger)).toBe(false);
  });

  it("is false when one device is behind, even if the other is ahead", () => {
    const mixed = frontierOfNodes(stamp("phone", 900), stamp("laptop", 9_000));
    expect(dominates(mixed, small)).toBe(false);
    expect(dominates(small, mixed)).toBe(false);
  });

  it("treats frontiers with the same stamps as the same, whatever order they were built in", () => {
    const other = frontierOfNodes(stamp("laptop", 2_000), stamp("phone", 1_000));
    expect(sameFrontier(small, other)).toBe(true);
    expect(sameFrontier(small, bigger)).toBe(false);
    expect(sameFrontier(bigger, small)).toBe(false);
  });

  it("does not call frontiers the same when the devices match and one has newer stamps", () => {
    const newer = frontierOfNodes(stamp("phone", 1_001), stamp("laptop", 2_000));
    expect(dominates(newer, small)).toBe(true);
    expect(sameFrontier(newer, small)).toBe(false);
    expect(sameFrontier(small, newer)).toBe(false);
  });

  it("does not call a frontier the same as one that dominates it with one more device", () => {
    const plusOne = observe(small, stamp("tablet", 1));
    expect(dominates(plusOne, small)).toBe(true);
    expect(sameFrontier(small, plusOne)).toBe(false);
  });

  it("makes the join the smallest frontier that dominates both, over 200 random pairs", () => {
    const random = mulberry32(3);
    const pool = Array.from({ length: 20 }, (_, seed) => simulateChecklist(seed, 30).snapshots.map(frontierOf)).flat();
    for (let i = 0; i < 200; i++) {
      const [a, b, c] = [pick(random, pool), pick(random, pool), pick(random, pool)];
      const joined = mergeFrontiers(a, b);
      expect(dominates(joined, a)).toBe(true);
      expect(dominates(joined, b)).toBe(true);
      const bound = mergeFrontiers(joined, c);
      expect(dominates(bound, joined)).toBe(true);
      // Anything that dominates both a and b dominates their join.
      expect(dominates(bound, a) && dominates(bound, b)).toBe(true);
      expect(dominates(a, b) && dominates(b, a)).toBe(sameFrontier(a, b));
    }
  });
});

describe("newestStamp", () => {
  it("is nothing for an empty frontier", () => {
    expect(newestStamp(emptyFrontier())).toBeUndefined();
  });

  it("is the newest stamp of any device, by wall time first", () => {
    const frontier = frontierOfNodes(stamp("phone", 1_000, 9), stamp("laptop", 2_000, 0), stamp("tablet", 1_500, 3));
    expect(newestStamp(frontier)).toEqual(stamp("laptop", 2_000, 0));
  });

  it("goes by counter when the wall times are the same, and by device name when both are", () => {
    expect(newestStamp(frontierOfNodes(stamp("a", 1_000, 1), stamp("b", 1_000, 2)))).toEqual(stamp("b", 1_000, 2));
    expect(newestStamp(frontierOfNodes(stamp("a", 1_000, 2), stamp("b", 1_000, 2)))).toEqual(stamp("b", 1_000, 2));
  });
});
