import { describe, expect, it } from "vitest";
import * as converge from "../src/index";

describe("what the package exports for frontiers and the saved format", () => {
  it("has the functions that make and compare frontiers", () => {
    for (const name of ["emptyFrontier", "frontierOf", "observe", "mergeFrontiers", "covers", "dominates", "sameFrontier", "newestStamp"]) {
      expect(typeof (converge as Record<string, unknown>)[name], name).toBe("function");
    }
  });

  it("has the writer of the saved format, and both version numbers", () => {
    expect(typeof converge.encodeSaved).toBe("function");
    expect(converge.VERSION).toBe(1);
    expect(converge.SAVED_VERSION).toBe(2);
    expect(converge.ROSTER_VERSION).toBe(3);
    expect(converge.RETIRED_VERSION).toBe(4);
    expect(converge.FORGOTTEN_VERSION).toBe(5);
  });

  it("has the default limit on views", () => {
    expect(converge.MAX_VIEWS).toBe(100);
  });

  it("has the function that forgets removals, and the limits on what a device remembers having forgotten", () => {
    expect(typeof converge.clearTombstones).toBe("function");
    expect(converge.MAX_CLEARED).toBe(10_000);
    expect(converge.MAX_NOTICE_TAGS).toBe(1_000);
    expect(typeof converge.isTag).toBe("function");
  });

  it("has the functions that make and join rosters, and the limits on them", () => {
    for (const name of ["emptyRoster", "admitDevice", "mergeRosters", "membersOf", "sameRoster", "memberNameProblem", "canonicalRoster", "rosterDigest", "readMembers"]) {
      expect(typeof (converge as Record<string, unknown>)[name], name).toBe("function");
    }
    expect(converge.MAX_MEMBERS).toBe(100);
    expect(converge.MAX_MEMBER_NAME_LENGTH).toBe(100);
  });

  it("has the functions that retire a device and say who counts once some are retired", () => {
    for (const name of ["retireDevice", "countingRoster", "retiredOf"]) {
      expect(typeof (converge as Record<string, unknown>)[name], name).toBe("function");
    }
    const roster = converge.admitDevice(converge.admitDevice(converge.emptyRoster(), "a"), "b");
    const retired = converge.retireDevice(roster, converge.emptyRoster(), "b");
    expect(converge.membersOf(converge.countingRoster(roster, retired))).toEqual(["a"]);
    expect(converge.membersOf(converge.retiredOf({ roster, joining: false, retired }))).toEqual(["b"]);
  });

  it("has the functions that make and join what a device keeps about who counts", () => {
    for (const name of ["unmanaged", "isUnmanaged", "membershipProblem", "mergeMemberships", "sameMembership", "canonicalMembership"]) {
      expect(typeof (converge as Record<string, unknown>)[name], name).toBe("function");
    }
    const joining: converge.Membership = { roster: converge.emptyRoster(), joining: true };
    expect(converge.mergeMemberships(converge.unmanaged(), joining).joining).toBe(true);
  });

  it("writes a document for a device that is joining that its own reader gives back with the membership", () => {
    const text = converge.encodeSaved(converge.emptyChecklist(), converge.emptyFrontier(), {
      roster: converge.emptyRoster(),
      joining: true,
    });
    const read = converge.decodeChecklist(text);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.version).toBe(3);
    expect(read.membership.joining).toBe(true);
  });

  it("writes a document that its own reader gives back with the frontier", () => {
    const clock = new converge.HybridClock("phone", () => 1_000);
    const { state } = converge.addItem(converge.emptyChecklist(), clock, "milk");
    const frontier = converge.frontierOf(state);
    const read = converge.decodeChecklist(converge.encodeSaved(state, frontier));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.version).toBe(2);
    expect(converge.sameFrontier(read.frontier, frontier)).toBe(true);
    expect(converge.digestOf(read.state)).toBe(converge.digestOf(state));
  });

  it("has the functions that make and join what a device forgot, and a document that holds it comes back whole", () => {
    for (const name of ["emptyForgotten", "mergeForgotten", "sameForgotten", "forgottenList", "newestForgotten", "canonicalForgotten", "readForgotten", "compareTags"]) {
      expect(typeof (converge as Record<string, unknown>)[name], name).toBe("function");
    }
    const older = converge.tagOf({ wall: 1_000, counter: 0, node: "phone" });
    const newer = converge.tagOf({ wall: 2_000, counter: 0, node: "laptop" });
    const forgotten = converge.mergeForgotten(converge.emptyForgotten(), [newer, older]);
    expect(converge.forgottenList(forgotten)).toEqual([older, newer]);
    const text = converge.encodeSaved(converge.emptyChecklist(), converge.emptyFrontier(), converge.unmanaged(), forgotten);
    const read = converge.decodeChecklist(text);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.version).toBe(5);
    expect(converge.sameForgotten(read.forgotten, forgotten)).toBe(true);
    expect(converge.readForgotten(converge.forgottenList(forgotten))).toMatchObject({ ok: true });
  });
});
