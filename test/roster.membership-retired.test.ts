import { describe, expect, it } from "vitest";
import {
  canonicalMembership,
  emptyRoster,
  membershipProblem,
  membersOf,
  mergeMemberships,
  retiredOf,
  sameMembership,
  unmanaged,
  type Membership,
  type Roster,
} from "../src/roster";

const roster = (...names: string[]): Roster => new Set(names);
const managed = (names: string[], retired: string[] = []): Membership =>
  retired.length === 0 ? { roster: roster(...names), joining: false } : { roster: roster(...names), joining: false, retired: roster(...retired) };

describe("retiredOf", () => {
  it("is nobody for a membership that says nothing of retired devices", () => {
    expect(retiredOf(managed(["a", "b"])).size).toBe(0);
    expect(retiredOf(unmanaged()).size).toBe(0);
  });

  it("is the devices the membership retired", () => {
    expect(membersOf(retiredOf(managed(["a", "b", "c"], ["c", "b"])))).toEqual(["b", "c"]);
  });
});

describe("membershipProblem with retired devices", () => {
  it("finds nothing wrong with a roster some of whose devices were retired, or with all of them retired", () => {
    expect(membershipProblem(managed(["a", "b", "c"], ["b"]))).toBeUndefined();
    expect(membershipProblem(managed(["a", "b"], ["a", "b"]))).toBeUndefined();
  });

  it("refuses a retired device that is not on the roster, since only a device on it can be retired", () => {
    expect(membershipProblem(managed(["a", "b"], ["z"]))).toMatch(/z is retired.*roster/);
  });

  it("refuses a retired device for a device that is joining and so holds no roster", () => {
    expect(membershipProblem({ roster: emptyRoster(), joining: true, retired: roster("a") })).toMatch(/a is retired/);
  });
});

describe("mergeMemberships with retired devices", () => {
  it("joins the retired devices by union, as it joins the rosters", () => {
    const merged = mergeMemberships(managed(["a", "b", "c"], ["b"]), managed(["a", "b", "c"], ["c"]));
    expect(membersOf(retiredOf(merged))).toEqual(["b", "c"]);
    expect(membersOf(merged.roster)).toEqual(["a", "b", "c"]);
  });

  it("keeps a device retired when the other side has never heard of the retirement, and the roster of the other side takes nobody back", () => {
    const merged = mergeMemberships(managed(["a", "b", "c"]), managed(["a", "b", "c"], ["c"]));
    expect(membersOf(retiredOf(merged))).toEqual(["c"]);
    expect(membersOf(retiredOf(mergeMemberships(managed(["a", "b", "c"], ["c"]), managed(["a", "b", "c"]))))).toEqual(["c"]);
  });

  it("adds to the roster the name of a device that only the other side holds and has retired", () => {
    const merged = mergeMemberships(managed(["a"]), managed(["a", "d"], ["d"]));
    expect(membersOf(merged.roster)).toEqual(["a", "d"]);
    expect(membersOf(retiredOf(merged))).toEqual(["d"]);
    expect(membershipProblem(merged)).toBeUndefined();
  });

  it("gives back the first membership itself when the second adds nothing, retired devices included", () => {
    const first = managed(["a", "b", "c"], ["b", "c"]);
    expect(mergeMemberships(first, managed(["a", "b"], ["b"]))).toBe(first);
    expect(mergeMemberships(first, first)).toBe(first);
  });

  it("makes a new membership when the second only adds a retirement", () => {
    const first = managed(["a", "b", "c"]);
    const merged = mergeMemberships(first, managed(["a", "b", "c"], ["c"]));
    expect(merged).not.toBe(first);
    expect(membersOf(retiredOf(merged))).toEqual(["c"]);
  });

  it("leaves the key off when neither side retired anybody, so a membership that retired nobody is what it always was", () => {
    const merged = mergeMemberships(managed(["a"]), managed(["b"]));
    expect(merged).toEqual({ roster: roster("a", "b"), joining: false });
    expect("retired" in merged).toBe(false);
  });

  it("does not change either membership it was given", () => {
    const first = managed(["a", "b"], ["a"]);
    const second = managed(["b", "c"], ["c"]);
    mergeMemberships(first, second);
    expect(membersOf(retiredOf(first))).toEqual(["a"]);
    expect(membersOf(retiredOf(second))).toEqual(["c"]);
    expect(membersOf(first.roster)).toEqual(["a", "b"]);
  });
});

describe("sameMembership with retired devices", () => {
  it("tells two memberships apart that differ only in who was retired", () => {
    expect(sameMembership(managed(["a", "b"]), managed(["a", "b"], ["b"]))).toBe(false);
    expect(sameMembership(managed(["a", "b"], ["a"]), managed(["a", "b"], ["b"]))).toBe(false);
  });

  it("calls two the same when they retired the same devices in any order, and when neither retired any", () => {
    expect(sameMembership(managed(["a", "b", "c"], ["b", "c"]), managed(["c", "b", "a"], ["c", "b"]))).toBe(true);
    expect(sameMembership(managed(["a"]), { roster: roster("a"), joining: false, retired: emptyRoster() })).toBe(true);
  });
});

describe("canonicalMembership with retired devices", () => {
  it("is the text it always was for a membership that retired nobody, empty retired set or none", () => {
    expect(canonicalMembership(managed(["b", "a"]))).toBe('[["a","b"],false]');
    expect(canonicalMembership({ roster: roster("a"), joining: false, retired: emptyRoster() })).toBe('[["a"],false]');
  });

  it("adds the retired devices, sorted, after the flag", () => {
    expect(canonicalMembership(managed(["a", "b", "c"], ["c", "b"]))).toBe('[["a","b","c"],false,["b","c"]]');
  });

  it("is different for memberships that differ only in who was retired, and the same for those that do not", () => {
    expect(canonicalMembership(managed(["a", "b"], ["a"]))).not.toBe(canonicalMembership(managed(["a", "b"], ["b"])));
    expect(canonicalMembership(managed(["b", "a"], ["b", "a"]))).toBe(canonicalMembership(managed(["a", "b"], ["a", "b"])));
  });
});
