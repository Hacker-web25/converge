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

describe("a device that was joining and wrote before it was told the roster", () => {
  /** The list a device that is waiting for a roster holds after it wrote one item, the way it is saved. */
  function waitingAndWritten() {
    const first = peerAt("tablet", { joining: true });
    first.add("tea");
    return { first, state: first.state, frontier: first.frontier, saved: first.membership() };
  }

  it("is refused when it starts from a list and says nothing, as a device that was given a list from anywhere", () => {
    const { state, saved } = waitingAndWritten();
    expect(() => peerAt("tablet", { roster: saved.roster, joining: saved.joining, state })).toThrow(/starts with no list/);
  });

  it("starts from its list when it says it is resuming, and is still joining", () => {
    const { first, state, frontier, saved } = waitingAndWritten();
    const again = peerAt("tablet", { roster: saved.roster, joining: saved.joining, resuming: true, state, frontier });
    expect(again.items().map((item) => item.text)).toEqual(["tea"]);
    expect(sameMembership(again.membership(), saved)).toBe(true);
    expect(again.membership().joining).toBe(true);
    expect(again.rosterDigest()).toBe(first.rosterDigest());
  });

  it("still takes nothing from a device that does not count once it holds a list", () => {
    const { state, frontier, saved } = waitingAndWritten();
    const again = peerAt("tablet", { roster: saved.roster, joining: saved.joining, resuming: true, state, frontier });
    const stranger = peerAt("zed");
    stranger.add("zed's milk");
    again.receive("zed", { kind: "state", state: stranger.state, reply: false });
    expect(again.items().map((item) => item.text)).toEqual(["tea"]);
  });

  it("keeps what it wrote when it is told the roster and given the list", () => {
    const { state, frontier, saved } = waitingAndWritten();
    const again = peerAt("tablet", { roster: saved.roster, joining: saved.joining, resuming: true, state, frontier });
    const phone = peerAt("phone");
    phone.found();
    phone.add("milk");
    phone.admit("tablet");
    again.receive("phone", { kind: "roster", roster: phone.roster, reply: false });
    again.receive("phone", { kind: "state", state: phone.state, reply: false });
    expect(again.membership().joining).toBe(false);
    expect(again.items().map((item) => item.text).sort()).toEqual(["milk", "tea"]);
  });

  it("does nothing for a device that is not joining, and a device that holds a roster starts from its list as before", () => {
    const { state, frontier } = waitingAndWritten();
    const managed = peerAt("tablet", { roster: new Set(["phone", "tablet"]), resuming: true, state, frontier });
    expect(managed.items().map((item) => item.text)).toEqual(["tea"]);
    expect(managed.membership().joining).toBe(false);
    const unmanaged = peerAt("tablet", { resuming: true, state, frontier });
    expect(isUnmanaged(unmanaged.membership())).toBe(true);
  });

  it("does not make a device that is joining with an empty list any different", () => {
    const again = peerAt("tablet", { joining: true, resuming: true });
    expect(again.items()).toEqual([]);
    expect(again.membership().joining).toBe(true);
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
