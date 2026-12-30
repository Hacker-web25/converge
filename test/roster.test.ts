import { describe, expect, it } from "vitest";
import {
  admitDevice,
  emptyRoster,
  MAX_MEMBER_NAME_LENGTH,
  MAX_MEMBERS,
  memberNameProblem,
  membersOf,
  mergeRosters,
  sameRoster,
  type Roster,
} from "../src/roster";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const roster = (...names: string[]): Roster => new Set(names);

const NAMES = ["a", "b", "c", "d", "e", "f", "g", "h"];

/** A roster of a random few of the names, in a random order of admission. */
function randomRoster(random: () => number): Roster {
  let made = emptyRoster();
  for (let i = randomInt(random, 6); i > 0; i--) made = admitDevice(made, pick(random, NAMES));
  return made;
}

describe("admitDevice", () => {
  it("puts a device on a roster and leaves the roster it was given alone", () => {
    const before = roster("a");
    const after = admitDevice(before, "b");
    expect(membersOf(after)).toEqual(["a", "b"]);
    expect(membersOf(before)).toEqual(["a"]);
  });

  it("gives back the roster itself when the device is already on it", () => {
    const before = roster("a", "b");
    expect(admitDevice(before, "b")).toBe(before);
  });

  it("refuses a name that is empty, too long, or the one the wire format keeps for everyone", () => {
    expect(() => admitDevice(emptyRoster(), "")).toThrow(RangeError);
    expect(() => admitDevice(emptyRoster(), "*")).toThrow(/"\*"/);
    expect(() => admitDevice(emptyRoster(), "x".repeat(MAX_MEMBER_NAME_LENGTH + 1))).toThrow(RangeError);
    expect(memberNameProblem("x".repeat(MAX_MEMBER_NAME_LENGTH))).toBeUndefined();
    expect(memberNameProblem("*a")).toBeUndefined();
  });

  it("holds up to the most devices and then refuses another, though not one that is already there", () => {
    let full = emptyRoster();
    for (let i = 0; i < MAX_MEMBERS; i++) full = admitDevice(full, `device-${i}`);
    expect(full.size).toBe(MAX_MEMBERS);
    expect(() => admitDevice(full, "one-more")).toThrow(/at most 100/);
    expect(admitDevice(full, "device-0")).toBe(full);
  });
});

describe("mergeRosters", () => {
  it("holds every device either roster holds", () => {
    expect(membersOf(mergeRosters(roster("a", "b"), roster("b", "c")))).toEqual(["a", "b", "c"]);
  });

  it("changes neither roster it is given", () => {
    const a = roster("a");
    const b = roster("b");
    mergeRosters(a, b);
    expect(membersOf(a)).toEqual(["a"]);
    expect(membersOf(b)).toEqual(["b"]);
  });

  it("gives back the first roster itself when the second adds nothing", () => {
    const a = roster("a", "b");
    expect(mergeRosters(a, roster("b"))).toBe(a);
    expect(mergeRosters(a, emptyRoster())).toBe(a);
    expect(membersOf(mergeRosters(emptyRoster(), roster("a")))).toEqual(["a"]);
  });

  it("is commutative, associative and idempotent over 300 random rosters, and is the smallest roster that holds both", () => {
    const random = mulberry32(11);
    for (let run = 0; run < 300; run++) {
      const [a, b, c] = [randomRoster(random), randomRoster(random), randomRoster(random)] as const;
      expect(sameRoster(mergeRosters(a, b), mergeRosters(b, a)), `run ${run}`).toBe(true);
      expect(sameRoster(mergeRosters(mergeRosters(a, b), c), mergeRosters(a, mergeRosters(b, c))), `run ${run}`).toBe(true);
      expect(sameRoster(mergeRosters(a, a), a), `run ${run}`).toBe(true);
      const merged = mergeRosters(a, b);
      for (const device of merged) expect(a.has(device) || b.has(device), `run ${run}`).toBe(true);
      for (const device of [...a, ...b]) expect(merged.has(device), `run ${run}`).toBe(true);
    }
  });
});

describe("membersOf", () => {
  it("lists the names in code unit order, whatever order they were admitted in", () => {
    expect(membersOf(roster("b", "a", "C", "B"))).toEqual(["B", "C", "a", "b"]);
  });

  it("sorts by code unit and not by locale", () => {
    expect(membersOf(roster("ä", "z", "a"))).toEqual(["a", "z", "ä"]);
  });

  it("lists nobody for an empty roster", () => {
    expect(membersOf(emptyRoster())).toEqual([]);
  });
});

describe("sameRoster", () => {
  it("is true for the same devices admitted in another order", () => {
    expect(sameRoster(roster("a", "b", "c"), roster("c", "a", "b"))).toBe(true);
    expect(sameRoster(emptyRoster(), emptyRoster())).toBe(true);
  });

  it("is false when one roster has a device the other lacks, in either direction and at the same size", () => {
    expect(sameRoster(roster("a"), roster("a", "b"))).toBe(false);
    expect(sameRoster(roster("a", "b"), roster("a"))).toBe(false);
    expect(sameRoster(roster("a", "b"), roster("a", "c"))).toBe(false);
  });
});
