import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, mergeChecklists, setText } from "../src/checklist";
import { emptyFrontier, frontierOf, mergeFrontiers, observe, type Frontier } from "../src/frontier";
import { compareHlc, type Hlc } from "../src/hlc";
import { simulateChecklist } from "./helpers/checklist-sim";
import { fixedClock } from "./helpers/lists";
import { mulberry32, pick } from "./helpers/prng";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

/** A frontier as plain data in a fixed order, so two of them can be compared with `toEqual`. */
function entries(frontier: Frontier): [string, Hlc][] {
  return [...frontier].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function frontierOfNodes(...stamps: Hlc[]): Frontier {
  return stamps.reduce(observe, emptyFrontier());
}

describe("observe", () => {
  it("takes in a stamp from a device the frontier has not heard of", () => {
    const next = observe(emptyFrontier(), stamp("phone", 1_000, 2));
    expect(entries(next)).toEqual([["phone", stamp("phone", 1_000, 2)]]);
  });

  it("takes in a newer stamp, by wall time and then by counter", () => {
    const first = frontierOfNodes(stamp("phone", 1_000, 5));
    expect(observe(first, stamp("phone", 1_001, 0)).get("phone")).toEqual(stamp("phone", 1_001, 0));
    expect(observe(first, stamp("phone", 1_000, 6)).get("phone")).toEqual(stamp("phone", 1_000, 6));
  });

  it("leaves the frontier itself alone for an older stamp or the same one", () => {
    const frontier = frontierOfNodes(stamp("phone", 1_000, 5));
    expect(observe(frontier, stamp("phone", 1_000, 4))).toBe(frontier);
    expect(observe(frontier, stamp("phone", 999, 9))).toBe(frontier);
    expect(observe(frontier, stamp("phone", 1_000, 5))).toBe(frontier);
  });

  it("does not change the frontier it was given", () => {
    const frontier = frontierOfNodes(stamp("phone", 1_000));
    observe(frontier, stamp("phone", 2_000));
    observe(frontier, stamp("laptop", 2_000));
    expect(entries(frontier)).toEqual([["phone", stamp("phone", 1_000)]]);
  });
});

describe("mergeFrontiers", () => {
  it("keeps the newer stamp for each device and every device either side has", () => {
    const a = frontierOfNodes(stamp("phone", 2_000), stamp("laptop", 1_000));
    const b = frontierOfNodes(stamp("phone", 1_000), stamp("laptop", 3_000), stamp("tablet", 500));
    expect(entries(mergeFrontiers(a, b))).toEqual([
      ["laptop", stamp("laptop", 3_000)],
      ["phone", stamp("phone", 2_000)],
      ["tablet", stamp("tablet", 500)],
    ]);
  });

  it("returns the first frontier itself when the second adds nothing", () => {
    const a = frontierOfNodes(stamp("phone", 2_000), stamp("laptop", 1_000));
    expect(mergeFrontiers(a, emptyFrontier())).toBe(a);
    expect(mergeFrontiers(a, a)).toBe(a);
    expect(mergeFrontiers(a, frontierOfNodes(stamp("phone", 1_000)))).toBe(a);
  });

  it("does not change either frontier it was given", () => {
    const a = frontierOfNodes(stamp("phone", 1_000));
    const b = frontierOfNodes(stamp("phone", 2_000), stamp("laptop", 1_000));
    mergeFrontiers(a, b);
    mergeFrontiers(b, a);
    expect(entries(a)).toEqual([["phone", stamp("phone", 1_000)]]);
    expect(entries(b)).toEqual([
      ["laptop", stamp("laptop", 1_000)],
      ["phone", stamp("phone", 2_000)],
    ]);
  });

  it("is commutative, associative and idempotent over frontiers of 300 random checklists", () => {
    const random = mulberry32(7);
    const pool = Array.from({ length: 30 }, (_, seed) => simulateChecklist(seed, 30).snapshots.map(frontierOf)).flat();
    for (let i = 0; i < 300; i++) {
      const [a, b, c] = [pick(random, pool), pick(random, pool), pick(random, pool)];
      expect(entries(mergeFrontiers(a, b))).toEqual(entries(mergeFrontiers(b, a)));
      expect(entries(mergeFrontiers(mergeFrontiers(a, b), c))).toEqual(entries(mergeFrontiers(a, mergeFrontiers(b, c))));
      expect(entries(mergeFrontiers(a, a))).toEqual(entries(a));
    }
  });

  it("is never behind either side, and is the newest of the two for every device", () => {
    const random = mulberry32(11);
    const pool = Array.from({ length: 20 }, (_, seed) => simulateChecklist(seed, 30).snapshots.map(frontierOf)).flat();
    for (let i = 0; i < 200; i++) {
      const [a, b] = [pick(random, pool), pick(random, pool)];
      const merged = mergeFrontiers(a, b);
      for (const node of new Set([...a.keys(), ...b.keys()])) {
        const best = [a.get(node), b.get(node)].filter((s): s is Hlc => s !== undefined).sort(compareHlc).pop();
        expect(merged.get(node)).toEqual(best);
      }
      expect(merged.size).toBe(new Set([...a.keys(), ...b.keys()]).size);
    }
  });
});

describe("a frontier and the checklist it came from", () => {
  it("can fall behind what a device held, because a newer write replaces an older one and its stamp goes with it", () => {
    const phone = fixedClock("phone", 1_000);
    const milk = addItem(emptyChecklist(), phone, "milk");
    const phoneEdit = setText(milk.state, phone, milk.id, "oat milk"); // the phone's newest stamp
    // The laptop has the phone's first list and writes the same text later.
    const laptop = fixedClock("laptop", 2_000);
    laptop.receive(phone.current());
    const laptopEdit = setText(milk.state, laptop, milk.id, "soy milk");
    const merged = mergeChecklists(phoneEdit, laptopEdit);

    const held = frontierOf(phoneEdit).get("phone") as Hlc;
    const left = frontierOf(merged).get("phone") as Hlc;
    expect(compareHlc(left, held)).toBeLessThan(0);
    // A device that kept its frontier apart does not lose the stamp.
    expect(mergeFrontiers(frontierOf(phoneEdit), frontierOf(merged)).get("phone")).toEqual(held);
  });

  it("is never beyond the join of the frontiers of the two checklists merged, over 100 random histories", () => {
    for (let seed = 0; seed < 100; seed++) {
      const { snapshots } = simulateChecklist(seed, 40);
      const random = mulberry32(seed);
      for (let i = 0; i < 10; i++) {
        const [a, b] = [pick(random, snapshots), pick(random, snapshots)];
        const joined = mergeFrontiers(frontierOf(a), frontierOf(b));
        for (const [node, stampOfMerge] of frontierOf(mergeChecklists(a, b))) {
          const bound = joined.get(node) as Hlc;
          expect(compareHlc(stampOfMerge, bound), `seed ${seed}`).toBeLessThanOrEqual(0);
        }
      }
    }
  });
});
