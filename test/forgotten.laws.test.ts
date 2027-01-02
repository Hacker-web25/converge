import { describe, expect, it } from "vitest";
import { forgottenList, mergeForgotten, newestForgotten, sameForgotten, type Forgotten } from "../src/forgotten";
import { tagOf } from "../src/orset";
import { mulberry32, randomInt } from "./helpers/prng";

const CASES = 300;

/** A set of up to 12 tags from a small pool, so that two sets overlap, and with wall times that have different numbers of digits. */
function randomForgotten(random: () => number): Forgotten {
  const tags = new Set<string>();
  const count = randomInt(random, 13);
  for (let i = 0; i < count; i++) {
    const wall = [9, 10, 99, 100, 1_000, 10_000][randomInt(random, 6)] as number;
    tags.add(tagOf({ wall, counter: randomInt(random, 3), node: ["phone", "laptop", "tab-b"][randomInt(random, 3)] as string }));
  }
  return tags;
}

describe("joining what devices forgot", () => {
  it("is the same in either order, in any grouping and when repeated, over random sets", () => {
    const random = mulberry32(2027);
    for (let i = 0; i < CASES; i++) {
      const a = randomForgotten(random);
      const b = randomForgotten(random);
      const c = randomForgotten(random);
      expect(sameForgotten(mergeForgotten(a, b), mergeForgotten(b, a)), `commutative, case ${i}`).toBe(true);
      expect(
        sameForgotten(mergeForgotten(mergeForgotten(a, b), c), mergeForgotten(a, mergeForgotten(b, c))),
        `associative, case ${i}`,
      ).toBe(true);
      expect(sameForgotten(mergeForgotten(a, a), a), `idempotent, case ${i}`).toBe(true);
    }
  });

  it("is the smallest set that holds both, over random sets", () => {
    const random = mulberry32(5);
    for (let i = 0; i < CASES; i++) {
      const a = randomForgotten(random);
      const b = randomForgotten(random);
      const merged = mergeForgotten(a, b);
      for (const tag of [...a, ...b]) expect(merged.has(tag), `case ${i}`).toBe(true);
      for (const tag of merged) expect(a.has(tag) || b.has(tag), `case ${i}`).toBe(true);
    }
  });
});

describe("the order the tags are kept in", () => {
  it("is the same for the same tags however the set was filled in, over random sets", () => {
    const random = mulberry32(88);
    for (let i = 0; i < CASES; i++) {
      const forgotten = randomForgotten(random);
      const shuffled = new Set([...forgotten].sort(() => random() - 0.5));
      expect(forgottenList(shuffled), `case ${i}`).toEqual(forgottenList(forgotten));
    }
  });

  it("makes the newest tags kept the same whatever order they were forgotten in, over random sets and limits", () => {
    const random = mulberry32(31);
    for (let i = 0; i < CASES; i++) {
      const forgotten = randomForgotten(random);
      const shuffled = new Set([...forgotten].sort(() => random() - 0.5));
      const max = randomInt(random, 14);
      const kept = newestForgotten(forgotten, max);
      expect(sameForgotten(kept, newestForgotten(shuffled, max)), `case ${i}`).toBe(true);
      expect(kept.size, `case ${i}`).toBe(Math.min(max, forgotten.size));
      // Every tag that was let go of is older than every one that was kept.
      const all = forgottenList(forgotten);
      const keptList = forgottenList(kept);
      expect(keptList, `case ${i}`).toEqual(all.slice(all.length - keptList.length));
    }
  });
});
