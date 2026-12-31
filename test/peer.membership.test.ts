import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { loadChecklist, saveChecklist } from "../src/persist";
import { emptyRoster, isUnmanaged, membersOf, sameMembership, type Membership } from "../src/roster";
import { MemoryStore } from "../src/store";

function peerAt(id: string, options: PeerOptions = {}, send: (to: string, message: SyncMessage) => void = () => {}): Peer {
  return new Peer(id, new HybridClock(id, () => 1_000), send, options);
}

describe("Peer.membership", () => {
  it("says a device that is not managed has nobody on its roster and is not joining", () => {
    expect(isUnmanaged(peerAt("phone").membership())).toBe(true);
  });

  it("says a device that is joining has no roster and is joining", () => {
    const membership = peerAt("tablet", { joining: true }).membership();
    expect(membership.roster.size).toBe(0);
    expect(membership.joining).toBe(true);
  });

  it("gives the roster the device holds, and says it is not joining, after it founded one", () => {
    const phone = peerAt("phone");
    phone.found();
    const membership = phone.membership();
    expect(membersOf(membership.roster)).toEqual(["phone"]);
    expect(membership.joining).toBe(false);
  });

  it("follows the roster as it grows", () => {
    const phone = peerAt("phone");
    phone.found();
    phone.admit("laptop");
    expect(membersOf(phone.membership().roster)).toEqual(["laptop", "phone"]);
  });

  it("says a device that was joining is not once a roster reaches it, though it was started as joining", () => {
    const tablet = peerAt("tablet", { joining: true });
    tablet.receive("phone", { kind: "roster", roster: new Set(["phone", "tablet"]), reply: false });
    const membership = tablet.membership();
    expect(membership.joining).toBe(false);
    expect(membersOf(membership.roster)).toEqual(["phone", "tablet"]);
  });

  it("says a device that was given a roster is not joining, whatever it was told at the start", () => {
    const tablet = peerAt("tablet", { joining: true, roster: new Set(["phone", "tablet"]) });
    expect(tablet.membership().joining).toBe(false);
  });

  it("makes a device that starts from it the same device, for each of the three kinds", () => {
    const founded = peerAt("a");
    founded.found();
    founded.admit("b");
    for (const first of [peerAt("c"), peerAt("d", { joining: true }), founded]) {
      const saved = first.membership();
      const again = peerAt(first.id, { roster: saved.roster, joining: saved.joining });
      expect(sameMembership(again.membership(), saved), first.id).toBe(true);
      expect(again.rosterDigest(), first.id).toBe(first.rosterDigest());
    }
  });

  it("keeps a device that started as joining joining, and so takes nothing from a device that does not count, as the one it was saved from", () => {
    const first = peerAt("tablet", { joining: true });
    const saved = first.membership();
    const again = peerAt("tablet", { roster: saved.roster, joining: saved.joining });
    const stranger = peerAt("zed");
    stranger.add("zed's milk");
    again.receive("zed", { kind: "state", state: stranger.state, reply: false });
    expect(again.items()).toEqual([]);
  });

  it("gives a roster that is the one the device holds, so one that is changed later by admitting is a new one", () => {
    const phone = peerAt("phone");
    phone.found();
    const before = phone.membership();
    phone.admit("laptop");
    expect(membersOf(before.roster)).toEqual(["phone"]);
    expect(membersOf(phone.membership().roster)).toEqual(["laptop", "phone"]);
  });
});

describe("a roster that goes into saved copies as it takes effect", () => {
  /** A device that saves its roster to two copies as `onRoster` is called, and notes what the copies held when each message left it. */
  function savingPeer(id: string, options: PeerOptions = {}) {
    const copies = [new MemoryStore(), new MemoryStore()];
    const held: Membership[] = [];
    let device: Peer | undefined;
    const made = new Peer(
      id,
      new HybridClock(id, () => 1_000),
      (_to, message) => {
        if (message.kind === "roster") held.push(loadChecklist(copies).membership);
      },
      {
        ...options,
        onRoster: (roster) => saveChecklist(copies, (device as Peer).state, (device as Peer).frontier, { roster, joining: false }),
      },
    );
    device = made;
    return { peer: made, copies, held };
  }

  it("is in the copies when a message that tells another device of it leaves", () => {
    const { peer, copies, held } = savingPeer("phone");
    peer.found();
    peer.admit("laptop");
    peer.admit("tablet");
    // Two names admitted, and each was told to every other device on the roster: 1 + 2 messages.
    expect(held.length).toBe(3);
    expect(held.map((membership) => membersOf(membership.roster))).toEqual([
      ["laptop", "phone"],
      ["laptop", "phone", "tablet"],
      ["laptop", "phone", "tablet"],
    ]);
    expect(membersOf(loadChecklist(copies).membership.roster)).toEqual(["laptop", "phone", "tablet"]);
  });

  it("is in the copies when a roster that another device sent is taken in", () => {
    const { peer, copies } = savingPeer("tablet", { joining: true });
    peer.receive("phone", { kind: "roster", roster: new Set(["phone", "tablet"]), reply: false });
    const loaded = loadChecklist(copies);
    expect(membersOf(loaded.membership.roster)).toEqual(["phone", "tablet"]);
    expect(loaded.membership.joining).toBe(false);
  });

  it("leaves the roster as it was, and tells nobody, when the save fails", () => {
    const sent: string[] = [];
    const phone = peerAt("phone", {
      onRoster: () => {
        throw new Error("the disk is full");
      },
    }, (_to, message) => sent.push(message.kind));
    expect(() => phone.found()).toThrow(/disk is full/);
    expect(phone.members()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("is not saved for a roster that adds nothing", () => {
    let saves = 0;
    const phone = peerAt("phone", { onRoster: () => saves++ });
    phone.found();
    expect(saves).toBe(1);
    phone.receive("laptop", { kind: "roster", roster: new Set(["phone"]), reply: false });
    phone.receive("phone", { kind: "roster", roster: emptyRoster(), reply: false });
    expect(saves).toBe(1);
  });
});
