import { describe, expect, it } from "vitest";
import {
  admitDevice,
  canonicalMembership,
  countingRoster,
  emptyRoster,
  membershipProblem,
  mergeMemberships,
  retiredOf,
  retireDevice,
  sameMembership,
  unmanaged,
  type Membership,
} from "../src/roster";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const NAMES = ["a", "b", "c", "d", "e", "f"];

/** A random membership of any kind, with some of the devices on its roster retired, and never one that cannot be a device's. */
function randomMembership(random: () => number): Membership {
  const kind = randomInt(random, 4);
  if (kind === 0) return unmanaged();
  if (kind === 1) return { roster: emptyRoster(), joining: true };
  let roster = emptyRoster();
  for (let i = 1 + randomInt(random, 5); i > 0; i--) roster = admitDevice(roster, pick(random, NAMES));
  let retired = emptyRoster();
  if (kind === 3) {
    for (let i = randomInt(random, 4); i > 0; i--) retired = retireDevice(roster, retired, pick(random, [...roster]));
  }
  return retired.size === 0 ? { roster, joining: false } : { roster, joining: false, retired };
}

describe("mergeMemberships over memberships with retired devices", () => {
  it("is commutative, associative and idempotent over 300 random memberships, and its retired devices are the union", () => {
    const random = mulberry32(41);
    for (let i = 0; i < 300; i++) {
      const [a, b, c] = [randomMembership(random), randomMembership(random), randomMembership(random)] as const;
      const label = `case ${i}`;
      expect(sameMembership(mergeMemberships(a, b), mergeMemberships(b, a)), label).toBe(true);
      expect(
        sameMembership(mergeMemberships(mergeMemberships(a, b), c), mergeMemberships(a, mergeMemberships(b, c))),
        label,
      ).toBe(true);
      expect(sameMembership(mergeMemberships(a, a), a), label).toBe(true);
      const merged = mergeMemberships(a, b);
      for (const device of [...retiredOf(a), ...retiredOf(b)]) expect(retiredOf(merged).has(device), label).toBe(true);
      expect(retiredOf(merged).size, label).toBe(new Set([...retiredOf(a), ...retiredOf(b)]).size);
      expect(membershipProblem(merged), label).toBeUndefined();
    }
  });

  it("never lets a device count again once any membership it has been merged with retired it", () => {
    const random = mulberry32(42);
    for (let run = 0; run < 200; run++) {
      let held = randomMembership(random);
      const everRetired = new Set<string>();
      for (let step = 0; step < 12; step++) {
        const other = randomMembership(random);
        for (const device of retiredOf(other)) everRetired.add(device);
        held = mergeMemberships(held, other);
        const counting = countingRoster(held.roster, retiredOf(held));
        for (const device of everRetired) expect(counting.has(device), `run ${run} step ${step}`).toBe(false);
      }
    }
  });

  it("counts a device only when both memberships count it, or the one that lacks its name has not heard of it", () => {
    const random = mulberry32(43);
    for (let i = 0; i < 300; i++) {
      const a = randomMembership(random);
      const b = randomMembership(random);
      const merged = mergeMemberships(a, b);
      const counted = countingRoster(merged.roster, retiredOf(merged));
      const countedByA = countingRoster(a.roster, retiredOf(a));
      const countedByB = countingRoster(b.roster, retiredOf(b));
      for (const device of counted) {
        expect(countedByA.has(device) || countedByB.has(device), `case ${i}: ${device}`).toBe(true);
        expect(retiredOf(a).has(device) || retiredOf(b).has(device), `case ${i}: ${device}`).toBe(false);
      }
    }
  });
});

describe("canonicalMembership over memberships with retired devices", () => {
  it("is different for any two memberships that say different things, over 2,000 random pairs", () => {
    const random = mulberry32(44);
    for (let i = 0; i < 2_000; i++) {
      const a = randomMembership(random);
      const b = randomMembership(random);
      expect(canonicalMembership(a) === canonicalMembership(b), `pair ${i}`).toBe(sameMembership(a, b));
    }
  });
});
