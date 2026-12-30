import { describe, expect, it } from "vitest";
import {
  admitDevice,
  canonicalRoster,
  emptyRoster,
  MAX_MEMBERS,
  membersOf,
  readMembers,
  rosterDigest,
  sameRoster,
  type Roster,
} from "../src/roster";
import { mulberry32, randomInt } from "./helpers/prng";

const roster = (...names: string[]): Roster => new Set(names);

describe("canonicalRoster and rosterDigest", () => {
  it("are the same for the same devices admitted in another order", () => {
    expect(canonicalRoster(roster("c", "a", "b"))).toBe(canonicalRoster(roster("a", "b", "c")));
    expect(rosterDigest(roster("c", "a", "b"))).toBe(rosterDigest(roster("a", "b", "c")));
  });

  it("are written as 14 hex digits, and an empty roster has one too", () => {
    expect(rosterDigest(roster("a"))).toMatch(/^[0-9a-f]{14}$/);
    expect(rosterDigest(emptyRoster())).toMatch(/^[0-9a-f]{14}$/);
  });

  it("differ when a device is missing or another one is there in its place", () => {
    const digests = new Set([roster("a", "b"), roster("a"), roster("a", "c"), roster("b"), emptyRoster()].map(rosterDigest));
    expect(digests.size).toBe(5);
  });

  it("cannot take one name with a comma or a quote in it for two", () => {
    expect(canonicalRoster(roster("a,b"))).not.toBe(canonicalRoster(roster("a", "b")));
    expect(rosterDigest(roster('a","b'))).not.toBe(rosterDigest(roster("a", "b")));
  });

  it("never give two different rosters one digest, over 2,000 random rosters", () => {
    const random = mulberry32(5);
    const seen = new Map<string, string>();
    for (let run = 0; run < 2_000; run++) {
      let made = emptyRoster();
      for (let i = randomInt(random, 8); i > 0; i--) made = admitDevice(made, `d${randomInt(random, 12)}`);
      const text = canonicalRoster(made);
      const digest = rosterDigest(made);
      const before = seen.get(digest);
      if (before !== undefined) expect(before, `digest ${digest}`).toBe(text);
      seen.set(digest, text);
    }
    expect(seen.size).toBeGreaterThan(500);
  });

  it("are kept for a roster object, so the same one is not worked out twice", () => {
    const made = roster("a", "b");
    expect(rosterDigest(made)).toBe(rosterDigest(made));
    expect(rosterDigest(admitDevice(made, "c"))).not.toBe(rosterDigest(made));
  });
});

describe("readMembers", () => {
  it("reads a list of names in order into the roster, and writes back what membersOf gives", () => {
    const read = readMembers(["a", "b", "c"]);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(sameRoster(read.roster, roster("a", "b", "c"))).toBe(true);
    expect(readMembers(membersOf(roster("z", "a", "m")))).toEqual({ ok: true, roster: roster("a", "m", "z") });
  });

  it("reads an empty list as an empty roster, which a device that is joining sends", () => {
    expect(readMembers([])).toEqual({ ok: true, roster: emptyRoster() });
  });

  it("reads exactly the most devices, and refuses one more", () => {
    const names = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => `d${String(i).padStart(3, "0")}`);
    expect(readMembers(names.slice(0, MAX_MEMBERS)).ok).toBe(true);
    expect(readMembers(names)).toEqual({ ok: false, error: `members must name no more than ${MAX_MEMBERS} devices` });
  });

  it("refuses anything that is not a list of names, with a reason", () => {
    for (const value of [undefined, null, "a", 7, {}, { length: 1 }]) {
      expect(readMembers(value), String(value)).toEqual({ ok: false, error: "members must be a list of names" });
    }
    expect(readMembers([1])).toEqual({ ok: false, error: "members must be names" });
    expect(readMembers(["a", null])).toEqual({ ok: false, error: "members must be names" });
  });

  it("refuses a name a device cannot have", () => {
    expect(readMembers([""])).toEqual({ ok: false, error: "members: a device's name must not be empty" });
    expect(readMembers(["*"]).ok).toBe(false);
    expect(readMembers(["x".repeat(101)]).ok).toBe(false);
  });

  it("refuses names that are out of order or listed twice, so a roster has one way to be written", () => {
    const wrong = { ok: false, error: "members must be in order, each after the one before" };
    expect(readMembers(["b", "a"])).toEqual(wrong);
    expect(readMembers(["a", "a"])).toEqual(wrong);
    expect(readMembers(["a", "c", "b"])).toEqual(wrong);
    expect(readMembers(["B", "a"]).ok).toBe(true);
  });

  it("never throws on random junk", () => {
    const random = mulberry32(9);
    const pieces: unknown[] = ["a", "", "*", 3, null, undefined, [], {}, ["a"], "z".repeat(150), true];
    const junk = () => pieces[randomInt(random, pieces.length)];
    for (let run = 0; run < 500; run++) {
      const list = Array.from({ length: randomInt(random, 6) }, junk);
      const value = random() < 0.2 ? junk() : list;
      expect(() => readMembers(value)).not.toThrow();
    }
  });
});
