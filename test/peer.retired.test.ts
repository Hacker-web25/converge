import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions } from "../src/peer";
import { membersOf, rosterDigest, type Roster } from "../src/roster";

function peerAt(id: string, options: PeerOptions = {}): Peer {
  return new Peer(id, new HybridClock(id, () => 1_000), () => {}, options);
}

const roster = (...names: string[]): Roster => new Set(names);

describe("a Peer that was given retired devices", () => {
  it("keeps the whole roster, and counts only the devices that were not retired", () => {
    const phone = peerAt("phone", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    expect(membersOf(phone.roster)).toEqual(["laptop", "phone", "tablet"]);
    expect(phone.members()).toEqual(["laptop", "phone"]);
    expect(phone.isMember("laptop")).toBe(true);
    expect(phone.isMember("tablet")).toBe(false);
    expect(phone.isMember()).toBe(true);
  });

  it("names the retired devices in code unit order, and says whether a device was retired, itself by default", () => {
    const phone = peerAt("phone", { roster: roster("phone", "b", "a", "c"), retired: roster("c", "a") });
    expect(phone.retiredDevices()).toEqual(["a", "c"]);
    expect(phone.isRetired("a")).toBe(true);
    expect(phone.isRetired("b")).toBe(false);
    expect(phone.isRetired("unknown")).toBe(false);
    expect(phone.isRetired()).toBe(false);
  });

  it("knows it was retired itself, and then does not count itself", () => {
    const tablet = peerAt("tablet", { roster: roster("phone", "tablet"), retired: roster("tablet") });
    expect(tablet.isRetired()).toBe(true);
    expect(tablet.isMember()).toBe(false);
    expect(tablet.members()).toEqual(["phone"]);
  });

  it("refuses a retired device that is not on the roster, and a roster of nobody with a retired device", () => {
    expect(() => peerAt("phone", { roster: roster("phone"), retired: roster("zed") })).toThrow(RangeError);
    expect(() => peerAt("phone", { roster: roster("phone"), retired: roster("zed") })).toThrow(/zed is retired/);
    expect(() => peerAt("phone", { retired: roster("phone") })).toThrow(RangeError);
  });

  it("does not change the set it was given", () => {
    const retired = roster("tablet");
    peerAt("phone", { roster: roster("phone", "tablet"), retired });
    expect(membersOf(retired)).toEqual(["tablet"]);
  });
});

describe("a Peer that retired nobody", () => {
  it("has nobody retired, and is what it was before: counting the whole roster and saving no retired key", () => {
    const phone = peerAt("phone", { roster: roster("laptop", "phone") });
    expect(phone.retiredDevices()).toEqual([]);
    expect(phone.isRetired("laptop")).toBe(false);
    expect(phone.members()).toEqual(["laptop", "phone"]);
    expect("retired" in phone.membership()).toBe(false);
  });

  it("has nobody retired when it is not managed or is joining", () => {
    expect(peerAt("phone").retiredDevices()).toEqual([]);
    expect(peerAt("phone", { joining: true }).retiredDevices()).toEqual([]);
    expect(peerAt("phone").isRetired()).toBe(false);
  });
});

describe("Peer.membership with retired devices", () => {
  it("names the retired devices next to the roster, so that a device started from it counts the same devices", () => {
    const phone = peerAt("phone", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    const kept = phone.membership();
    expect(membersOf(kept.roster)).toEqual(["laptop", "phone", "tablet"]);
    expect(membersOf(kept.retired ?? roster())).toEqual(["tablet"]);
    expect(kept.joining).toBe(false);
    const again = peerAt("phone", { roster: kept.roster, ...(kept.retired ? { retired: kept.retired } : {}) });
    expect(again.members()).toEqual(phone.members());
    expect(again.retiredDevices()).toEqual(phone.retiredDevices());
    expect(again.rosterDigest()).toBe(phone.rosterDigest());
  });
});

describe("Peer.rosterDigest with retired devices", () => {
  it("is the fingerprint of the devices that count, so a device that retired one counts what a device that never had it counts", () => {
    const retired = peerAt("phone", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    const never = peerAt("laptop", { roster: roster("laptop", "phone") });
    expect(retired.rosterDigest()).toBe(rosterDigest(roster("laptop", "phone")));
    expect(retired.rosterDigest()).toBe(never.rosterDigest());
  });

  it("differs from the fingerprint of a device that has not heard of the retirement", () => {
    const retired = peerAt("phone", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    const unaware = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    expect(retired.rosterDigest()).not.toBe(unaware.rosterDigest());
  });

  it("is a fingerprint, not nothing, for a device whose roster has no device left that counts", () => {
    const everyone = peerAt("phone", { roster: roster("laptop", "phone"), retired: roster("laptop", "phone") });
    expect(everyone.members()).toEqual([]);
    expect(everyone.rosterDigest()).toBe(rosterDigest(roster()));
  });
});

describe("PeerOptions.onRoster", () => {
  it("is given the devices that were retired after the roster, none for a roster that retired nobody", () => {
    const seen: { roster: string[]; retired: string[] }[] = [];
    const phone = peerAt("phone", { onRoster: (next, retired) => seen.push({ roster: membersOf(next), retired: membersOf(retired) }) });
    phone.found();
    phone.admit("laptop");
    expect(seen).toEqual([
      { roster: ["phone"], retired: [] },
      { roster: ["laptop", "phone"], retired: [] },
    ]);
  });

  it("is given the retired devices the device holds, when the roster changes", () => {
    const seen: string[][] = [];
    const phone = peerAt("phone", {
      roster: roster("phone", "tablet"),
      retired: roster("tablet"),
      onRoster: (_next, retired) => seen.push(membersOf(retired)),
    });
    phone.admit("laptop");
    expect(seen).toEqual([["tablet"]]);
  });
});
