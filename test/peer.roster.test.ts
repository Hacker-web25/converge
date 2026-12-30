import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions } from "../src/peer";
import { admitDevice, emptyRoster, MAX_MEMBERS, rosterDigest, type Roster } from "../src/roster";

function peerAt(id: string, options: PeerOptions = {}): Peer {
  return new Peer(id, new HybridClock(id, () => 1_000), () => {}, options);
}

const roster = (...names: string[]): Roster => new Set(names);

describe("a Peer that is not managed", () => {
  it("has an empty roster, is on nobody's roster, and has no fingerprint of one", () => {
    const phone = peerAt("phone");
    expect(phone.roster.size).toBe(0);
    expect(phone.members()).toEqual([]);
    expect(phone.isMember()).toBe(false);
    expect(phone.isMember("laptop")).toBe(false);
    expect(phone.rosterDigest()).toBeUndefined();
  });

  it("cannot admit anyone, since it is not on a roster itself", () => {
    expect(() => peerAt("phone").admit("laptop")).toThrow(/phone is not on the roster/);
  });
});

describe("Peer.found", () => {
  it("makes a roster of one with the device on it", () => {
    const phone = peerAt("phone");
    phone.found();
    expect(phone.members()).toEqual(["phone"]);
    expect(phone.isMember()).toBe(true);
    expect(phone.rosterDigest()).toBe(rosterDigest(roster("phone")));
  });

  it("is refused for a device that has a roster already, and for one that is joining", () => {
    const phone = peerAt("phone");
    phone.found();
    expect(() => phone.found()).toThrow(/already has a roster/);
    expect(() => peerAt("tablet", { roster: roster("phone") }).found()).toThrow(/already has a roster/);
    expect(() => peerAt("tablet", { joining: true }).found()).toThrow(/is joining a roster/);
  });

  it("leaves the list as it was", () => {
    const phone = peerAt("phone");
    phone.add("milk");
    const before = phone.state;
    phone.found();
    expect(phone.state).toBe(before);
  });
});

describe("Peer.admit", () => {
  it("puts a device on the roster and says so, and says no when it was there already", () => {
    const phone = peerAt("phone");
    phone.found();
    expect(phone.admit("laptop")).toBe(true);
    expect(phone.members()).toEqual(["laptop", "phone"]);
    expect(phone.admit("laptop")).toBe(false);
    expect(phone.admit("phone")).toBe(false);
    expect(phone.members()).toEqual(["laptop", "phone"]);
  });

  it("keeps the roster object when nobody new is admitted, and replaces it when somebody is", () => {
    const phone = peerAt("phone");
    phone.found();
    const before = phone.roster;
    phone.admit("phone");
    expect(phone.roster).toBe(before);
    phone.admit("laptop");
    expect(phone.roster).not.toBe(before);
    expect([...before]).toEqual(["phone"]);
  });

  it("is refused for a device that is not on the roster, even when it holds one", () => {
    const stranger = peerAt("tablet", { roster: roster("phone", "laptop") });
    expect(() => stranger.admit("watch")).toThrow(/tablet is not on the roster/);
    expect(stranger.members()).toEqual(["laptop", "phone"]);
  });

  it("refuses a name a device cannot have, and a roster that is full, and changes nothing", () => {
    const phone = peerAt("phone");
    phone.found();
    expect(() => phone.admit("")).toThrow(RangeError);
    expect(() => phone.admit("*")).toThrow(RangeError);
    let full = admitDevice(emptyRoster(), "phone");
    for (let i = 1; i < MAX_MEMBERS; i++) full = admitDevice(full, `device-${i}`);
    const crowded = peerAt("phone", { roster: full });
    expect(() => crowded.admit("one-more")).toThrow(/at most 100/);
    expect(phone.members()).toEqual(["phone"]);
    expect(crowded.roster.size).toBe(MAX_MEMBERS);
  });
});

describe("PeerOptions.onRoster", () => {
  it("is called with each new roster before it takes effect, once for each change", () => {
    const seen: { next: string[]; during: string[] }[] = [];
    const phone: Peer = peerAt("phone", {
      onRoster: (next) => seen.push({ next: [...next].sort(), during: phone.members() }),
    });
    phone.found();
    phone.admit("laptop");
    phone.admit("laptop");
    expect(seen).toEqual([
      { next: ["phone"], during: [] },
      { next: ["laptop", "phone"], during: ["phone"] },
    ]);
  });

  it("leaves the roster as it was when it throws, and lets the error out", () => {
    const phone = peerAt("phone", {
      onRoster: () => {
        throw new Error("storage is full");
      },
    });
    expect(() => phone.found()).toThrow("storage is full");
    expect(phone.members()).toEqual([]);
  });
});

describe("PeerOptions.roster and joining", () => {
  it("starts from the roster it is given", () => {
    const tablet = peerAt("tablet", { roster: roster("phone", "tablet") });
    expect(tablet.members()).toEqual(["phone", "tablet"]);
    expect(tablet.isMember()).toBe(true);
    expect(tablet.rosterDigest()).toBe(rosterDigest(roster("tablet", "phone")));
  });

  it("refuses a roster that is over the limit", () => {
    const names = Array.from({ length: MAX_MEMBERS + 1 }, (_, i) => `d${i}`);
    expect(() => peerAt("d0", { roster: new Set(names) })).toThrow(RangeError);
  });

  it("will not let a device that has a list of its own join, whether the list holds an item or only a field", () => {
    const old = peerAt("old");
    old.add("milk");
    expect(() => peerAt("new", { joining: true, state: old.state })).toThrow(/starts with no list/);
    old.remove(old.items()[0]!.id);
    expect(() => peerAt("new", { joining: true, state: old.state })).toThrow(/starts with no list/);
    expect(peerAt("new", { joining: true }).members()).toEqual([]);
  });

  it("will not let a device join that holds only the registers of items it forgot, or only adds with no registers", () => {
    const old = peerAt("old");
    old.add("milk");
    old.remove(old.items()[0]!.id);
    expect(old.clear([])).toBe(1);
    expect(old.state.items.adds.size).toBe(0);
    expect(old.state.fields.size).toBe(1);
    expect(() => peerAt("new", { joining: true, state: old.state })).toThrow(/starts with no list/);
    const fresh = peerAt("old");
    fresh.add("milk");
    const addsOnly = { ...fresh.state, fields: new Map() };
    expect(addsOnly.items.adds.size).toBe(1);
    expect(() => peerAt("new", { joining: true, state: addsOnly })).toThrow(/starts with no list/);
  });

  it("lets a device that is given a roster start from its list, since it is not joining", () => {
    const old = peerAt("old");
    old.add("milk");
    const back = peerAt("old", { joining: true, roster: roster("old"), state: old.state });
    expect(back.items().map((item) => item.text)).toEqual(["milk"]);
  });
});
