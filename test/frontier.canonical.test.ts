import { describe, expect, it } from "vitest";
import { canonicalFrontier, emptyFrontier, observe, type Frontier } from "../src/frontier";
import type { Hlc } from "../src/hlc";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

function frontierOfNodes(...stamps: Hlc[]): Frontier {
  return stamps.reduce(observe, emptyFrontier());
}

describe("canonicalFrontier", () => {
  it("is an empty list for an empty frontier", () => {
    expect(canonicalFrontier(emptyFrontier())).toBe("[]");
  });

  it("writes one tag for each device, in order of the devices' names by code unit", () => {
    const frontier = frontierOfNodes(stamp("phone", 1_000, 3), stamp("laptop", 2_000), stamp("Zed", 5, 1));
    expect(canonicalFrontier(frontier)).toBe('["5:1:Zed","2000:0:laptop","1000:3:phone"]');
  });

  it("is the same text for the same stamps whatever order they were taken in", () => {
    const a = frontierOfNodes(stamp("phone", 1_000), stamp("laptop", 2_000));
    const b = frontierOfNodes(stamp("laptop", 2_000), stamp("phone", 1_000));
    expect(canonicalFrontier(a)).toBe(canonicalFrontier(b));
  });

  it("is different when any stamp is, by wall time, counter or device", () => {
    const base = canonicalFrontier(frontierOfNodes(stamp("phone", 1_000, 1)));
    expect(canonicalFrontier(frontierOfNodes(stamp("phone", 1_001, 1)))).not.toBe(base);
    expect(canonicalFrontier(frontierOfNodes(stamp("phone", 1_000, 2)))).not.toBe(base);
    expect(canonicalFrontier(frontierOfNodes(stamp("tablet", 1_000, 1)))).not.toBe(base);
  });

  it("cannot be confused by a device name that looks like part of a stamp", () => {
    const one = frontierOfNodes(stamp("a:1:b", 1_000));
    const two = frontierOfNodes(stamp("b", 1_000), stamp("a", 1_000));
    expect(canonicalFrontier(one)).toBe('["1000:0:a:1:b"]');
    expect(canonicalFrontier(one)).not.toBe(canonicalFrontier(two));
  });
});
