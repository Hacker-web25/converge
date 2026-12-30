import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions } from "../src/peer";
import { rosterDigest, type Roster } from "../src/roster";

const roster = (...names: string[]): Roster => new Set(names);
const TRIO = roster("phone", "laptop", "tablet");
const TRIO_MARK = rosterDigest(TRIO);

function peerAt(id: string, options: PeerOptions = {}): Peer {
  return new Peer(id, new HybridClock(id, () => 1_000), () => {}, options);
}

/** A phone that removed milk, with a given roster, and the checklist the other devices hold. */
function phoneWithARemoval(options: PeerOptions = {}) {
  const phone = peerAt("phone", options);
  const milk = phone.add("milk");
  phone.add("eggs");
  phone.remove(milk);
  const held = phone.state;
  return { phone, held, milk, tag: [...phone.state.items.removed][0] as string };
}

/** The phone is told, as a device on the roster would tell it, that `from` holds what the phone holds. */
const holds = (phone: Peer, from: string, held: Peer["state"], mark: string = TRIO_MARK) =>
  phone.receive(from, { kind: "state", state: held, reply: false, rosterDigest: mark });

describe("Peer.clearable with no roster given", () => {
  it("lists nothing for a device that has no roster, where an empty roster that is given lists everything", () => {
    const { phone, tag } = phoneWithARemoval();
    expect(phone.clearable()).toEqual([]);
    expect(phone.clearable([])).toEqual([tag]);
  });

  it("lists nothing for a device that is joining, or that is not on the roster it holds", () => {
    expect(peerAt("tablet", { joining: true }).clearable()).toEqual([]);
    const { phone } = phoneWithARemoval({ roster: roster("laptop") });
    expect(phone.clearable()).toEqual([]);
    expect(phone.clearable([])).not.toEqual([]);
  });

  it("lists every removal for a device that is alone on its roster, since there is nobody else to wait for", () => {
    const { phone, tag } = phoneWithARemoval();
    phone.found();
    expect(phone.clearable()).toEqual([tag]);
  });

  it("waits for every device on the roster, each by what it has shown", () => {
    const { phone, held, tag } = phoneWithARemoval({ roster: TRIO });
    expect(phone.clearable()).toEqual([]);
    holds(phone, "laptop", held);
    expect(phone.clearable()).toEqual([]);
    holds(phone, "tablet", held);
    expect(phone.clearable()).toEqual([tag]);
  });

  it("does not take proof from a device that counted other devices when it sent it", () => {
    const { phone, held } = phoneWithARemoval({ roster: TRIO });
    holds(phone, "laptop", held);
    holds(phone, "tablet", held, rosterDigest(roster("phone", "tablet", "watch")));
    expect(phone.clearable()).toEqual([]);
  });

  it("waits for a device that has been admitted and has said nothing, however long", () => {
    const { phone, held } = phoneWithARemoval({ roster: roster("phone", "laptop") });
    holds(phone, "laptop", held, rosterDigest(roster("phone", "laptop")));
    expect(phone.clearable()).not.toEqual([]);
    phone.admit("tablet");
    expect(phone.clearable()).toEqual([]);
    phone.hello("tablet");
    expect(phone.clearable()).toEqual([]);
  });

  it("lists only the removals every device has shown, and leaves the others", () => {
    const { phone, held, tag } = phoneWithARemoval({ roster: TRIO });
    const bread = phone.add("bread");
    phone.remove(bread);
    const second = [...phone.state.items.removed].find((candidate) => candidate !== tag) as string;
    holds(phone, "laptop", held);
    holds(phone, "tablet", held);
    holds(phone, "laptop", phone.state);
    expect(phone.clearable()).toEqual([tag]);
    expect(phone.state.items.removed.has(second)).toBe(true);
  });

  it("is told what to count when a roster is given, whatever the device's own says", () => {
    const { phone, held, tag } = phoneWithARemoval({ roster: TRIO });
    holds(phone, "laptop", held);
    expect(phone.clearable(["laptop"])).toEqual([tag]);
    expect(phone.clearable(["laptop", "tablet"])).toEqual([]);
  });
});

describe("Peer.clear with no roster given", () => {
  it("forgets nothing, says so, and saves nothing, for a device that has no roster", () => {
    const saved: unknown[] = [];
    const { phone } = phoneWithARemoval({ onChange: (state) => saved.push(state) });
    saved.length = 0;
    const before = phone.state;
    expect(phone.clear()).toBe(0);
    expect(phone.state).toBe(before);
    expect(saved).toEqual([]);
  });

  it("forgets the removals every device on the roster has shown, hands the smaller list to onChange, and shows the same items", () => {
    const saved: Peer["state"][] = [];
    const { phone, held } = phoneWithARemoval({ roster: TRIO, onChange: (state) => saved.push(state) });
    const shown = phone.items().map((item) => item.text);
    holds(phone, "laptop", held);
    holds(phone, "tablet", held);
    saved.length = 0;
    expect(phone.clear()).toBe(1);
    expect(saved.length).toBe(1);
    expect(phone.state.items.removed.size).toBe(0);
    expect(phone.items().map((item) => item.text)).toEqual(shown);
    expect(phone.clear()).toBe(0);
  });

  it("forgets everything at once for a device that is alone on its roster", () => {
    const { phone } = phoneWithARemoval();
    phone.found();
    expect(phone.clear()).toBe(1);
    expect(phone.state.items.removed.size).toBe(0);
  });

  it("leaves the removal alone while one device on the roster has not shown that it holds it", () => {
    const { phone, held } = phoneWithARemoval({ roster: TRIO });
    holds(phone, "laptop", held);
    expect(phone.clear()).toBe(0);
    expect(phone.state.items.removed.size).toBe(1);
  });
});
