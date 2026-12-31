import { describe, expect, it } from "vitest";
import {
  admitDevice,
  canonicalMembership,
  emptyRoster,
  isUnmanaged,
  MAX_MEMBER_NAME_LENGTH,
  MAX_MEMBERS,
  membershipProblem,
  membersOf,
  mergeMemberships,
  mergeRosters,
  sameMembership,
  unmanaged,
  type Membership,
  type Roster,
} from "../src/roster";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const roster = (...names: string[]): Roster => new Set(names);
const managed = (...names: string[]): Membership => ({ roster: roster(...names), joining: false });
const joining: Membership = { roster: emptyRoster(), joining: true };

const NAMES = ["a", "b", "c", "d", "e", "f"];

/** A random membership of any of the three kinds, and never one that cannot be a device's. */
function randomMembership(random: () => number): Membership {
  const kind = randomInt(random, 3);
  if (kind === 0) return unmanaged();
  if (kind === 1) return joining;
  let made = emptyRoster();
  for (let i = 1 + randomInt(random, 4); i > 0; i--) made = admitDevice(made, pick(random, NAMES));
  return { roster: made, joining: false };
}

describe("unmanaged and isUnmanaged", () => {
  it("is nobody on the roster and not waiting for one, and a new one every time", () => {
    const first = unmanaged();
    expect(first.roster.size).toBe(0);
    expect(first.joining).toBe(false);
    expect(unmanaged()).not.toBe(first);
    expect(unmanaged().roster).not.toBe(first.roster);
  });

  it("is true only for a device with no roster that is not joining", () => {
    expect(isUnmanaged(unmanaged())).toBe(true);
    expect(isUnmanaged(joining)).toBe(false);
    expect(isUnmanaged(managed("a"))).toBe(false);
  });
});

describe("membershipProblem", () => {
  it("finds nothing wrong with a device of each kind", () => {
    expect(membershipProblem(unmanaged())).toBeUndefined();
    expect(membershipProblem(joining)).toBeUndefined();
    expect(membershipProblem(managed("a", "b"))).toBeUndefined();
  });

  it("refuses a device that is joining and holds a roster, since a device that holds one is no longer waiting", () => {
    expect(membershipProblem({ roster: roster("a"), joining: true })).toMatch(/not joining/);
  });

  it("holds up to the most devices and refuses one more", () => {
    const names = (count: number) => Array.from({ length: count }, (_, i) => `device-${i}`);
    expect(membershipProblem(managed(...names(MAX_MEMBERS)))).toBeUndefined();
    expect(membershipProblem(managed(...names(MAX_MEMBERS + 1)))).toMatch(/at most 100/);
  });

  it("refuses a name that no device can have, as admitting one does", () => {
    expect(membershipProblem(managed("a", ""))).toMatch(/empty/);
    expect(membershipProblem(managed("*"))).toMatch(/"\*"/);
    expect(membershipProblem(managed("x".repeat(MAX_MEMBER_NAME_LENGTH + 1)))).toMatch(/at most 100 characters/);
    expect(membershipProblem(managed("x".repeat(MAX_MEMBER_NAME_LENGTH)))).toBeUndefined();
  });
});

describe("mergeMemberships", () => {
  it("joins the rosters by union", () => {
    expect(membersOf(mergeMemberships(managed("a", "b"), managed("b", "c")).roster)).toEqual(["a", "b", "c"]);
  });

  it("keeps a device that was joining joining while neither copy holds a roster, whichever copy says it", () => {
    expect(mergeMemberships(joining, unmanaged()).joining).toBe(true);
    expect(mergeMemberships(unmanaged(), joining).joining).toBe(true);
    expect(mergeMemberships(joining, joining).joining).toBe(true);
    expect(mergeMemberships(unmanaged(), unmanaged()).joining).toBe(false);
  });

  it("makes a device that holds a roster no longer joining, whichever copy holds the roster", () => {
    for (const merged of [mergeMemberships(joining, managed("a", "b")), mergeMemberships(managed("a", "b"), joining)]) {
      expect(merged.joining).toBe(false);
      expect(membersOf(merged.roster)).toEqual(["a", "b"]);
    }
  });

  it("gives back the first membership itself when the second adds nothing to it", () => {
    const held = managed("a", "b");
    expect(mergeMemberships(held, managed("b"))).toBe(held);
    expect(mergeMemberships(held, held)).toBe(held);
    expect(mergeMemberships(held, unmanaged())).toBe(held);
    expect(mergeMemberships(held, joining)).toBe(held);
    expect(mergeMemberships(joining, joining)).toBe(joining);
    expect(mergeMemberships(joining, unmanaged())).toBe(joining);
    const bare = unmanaged();
    expect(mergeMemberships(bare, unmanaged())).toBe(bare);
  });

  it("gives back a new membership when it adds a name, or turns a device that is not managed into one that is joining", () => {
    const held = managed("a");
    expect(mergeMemberships(held, managed("a", "b"))).not.toBe(held);
    const bare = unmanaged();
    const merged = mergeMemberships(bare, joining);
    expect(merged).not.toBe(bare);
    expect(merged.joining).toBe(true);
  });

  it("leaves the memberships it was given alone", () => {
    const first = managed("a");
    const second = managed("b");
    mergeMemberships(first, second);
    expect(membersOf(first.roster)).toEqual(["a"]);
    expect(membersOf(second.roster)).toEqual(["b"]);
    const waiting = { ...joining };
    mergeMemberships(waiting, first);
    expect(waiting.joining).toBe(true);
  });

  it("is commutative, associative and idempotent over 300 random memberships, and its roster is the union", () => {
    const random = mulberry32(31);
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
      expect(sameMembership({ roster: merged.roster, joining: false }, { roster: mergeRosters(a.roster, b.roster), joining: false }), label).toBe(true);
      expect(membershipProblem(merged), label).toBeUndefined();
    }
  });
});

describe("sameMembership", () => {
  it("is true for the same devices admitted in another order", () => {
    expect(sameMembership(managed("a", "b", "c"), managed("c", "a", "b"))).toBe(true);
  });

  it("tells a device that is joining from one that is not managed, and rosters that differ", () => {
    expect(sameMembership(joining, unmanaged())).toBe(false);
    expect(sameMembership(unmanaged(), unmanaged())).toBe(true);
    expect(sameMembership(managed("a"), managed("a", "b"))).toBe(false);
    expect(sameMembership(managed("a", "b"), managed("a", "c"))).toBe(false);
  });
});

describe("canonicalMembership", () => {
  it("is the same text for the same devices admitted in another order", () => {
    expect(canonicalMembership(managed("b", "a"))).toBe(canonicalMembership(managed("a", "b")));
  });

  it("writes the names in code unit order, and then whether the device is joining", () => {
    expect(canonicalMembership(managed("b", "B", "a"))).toBe('[["B","a","b"],false]');
    expect(canonicalMembership(joining)).toBe("[[],true]");
    expect(canonicalMembership(unmanaged())).toBe("[[],false]");
  });

  it("differs when the roster differs or the device is joining, and a name with a comma is not two names", () => {
    const texts = new Set([
      canonicalMembership(unmanaged()),
      canonicalMembership(joining),
      canonicalMembership(managed("a")),
      canonicalMembership(managed("a", "b")),
      canonicalMembership(managed("a,b")),
    ]);
    expect(texts.size).toBe(5);
  });

  it("is different for any two memberships that say different things, over 2,000 random pairs", () => {
    const random = mulberry32(32);
    for (let i = 0; i < 2_000; i++) {
      const a = randomMembership(random);
      const b = randomMembership(random);
      expect(canonicalMembership(a) === canonicalMembership(b), `pair ${i}`).toBe(sameMembership(a, b));
    }
  });
});
