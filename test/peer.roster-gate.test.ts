import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { rosterDigest, type Roster } from "../src/roster";

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

function peerAt(id: string, options: PeerOptions = {}) {
  const sent: Sent[] = [];
  const saved: unknown[] = [];
  const peer = new Peer(id, new HybridClock(id, () => 1_000), (to, message) => sent.push({ to, message }), {
    onChange: (state) => saved.push(state),
    ...options,
  });
  return { peer, sent, saved };
}

const roster = (...names: string[]): Roster => new Set(names);
const kinds = (sent: readonly Sent[]) => sent.map(({ message }) => message.kind);
const OTHER = "0".repeat(14);

/** A list the tablet made, for the other devices to be sent. */
function tabletList() {
  const tablet = peerAt("tablet");
  tablet.peer.add("tea");
  return tablet.peer.state;
}

describe("giving list data", () => {
  it("is to anyone, for a device that has no roster, as it always was", () => {
    const { peer, sent } = peerAt("phone");
    peer.add("milk");
    peer.receive("stranger", { kind: "hello", digest: OTHER });
    expect(kinds(sent)).toEqual(["state"]);
  });

  it("is to a device on the roster, whose greeting shows that the lists differ", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop") });
    peer.add("milk");
    peer.receive("laptop", { kind: "hello", digest: OTHER, rosterDigest: rosterDigest(roster("phone", "laptop")) });
    expect(kinds(sent)).toEqual(["state"]);
  });

  it("is not to a device that is not on the roster, which is told who does count instead", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop") });
    peer.add("milk");
    peer.receive("stranger", { kind: "hello", digest: OTHER });
    expect(sent).toEqual([{ to: "stranger", message: { kind: "roster", roster: peer.roster, reply: true } }]);
  });

  it("is not a summary of a long list either, and not slices in answer to one", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop"), wholeStateUpTo: 1 });
    for (let i = 0; i < 4; i++) peer.add(`item ${i}`);
    peer.receive("stranger", { kind: "hello", digest: OTHER });
    expect(kinds(sent)).toEqual(["roster"]);
    sent.length = 0;
    peer.receive("stranger", { kind: "summary", digest: OTHER, count: 8, digests: "0".repeat(8 * 14) });
    expect(sent).toEqual([]);
  });

  it("is not to a device that is on the roster when this device is not, which is not admitted itself", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop") });
    peer.receive("laptop", { kind: "hello", digest: OTHER, rosterDigest: rosterDigest(roster("laptop")) });
    expect(sent).toEqual([]);
  });

  it("is not by a device that is joining and has no roster yet", () => {
    const { peer, sent } = peerAt("tablet", { joining: true });
    peer.receive("phone", { kind: "hello", digest: OTHER, rosterDigest: rosterDigest(roster("phone", "tablet")) });
    expect(kinds(sent)).toEqual(["roster"]);
  });
});

describe("taking list data", () => {
  it("is from anyone, for a device that has no roster, as it always was", () => {
    const { peer, saved } = peerAt("phone");
    peer.receive("stranger", { kind: "state", state: tabletList(), reply: false });
    expect(peer.items().map((item) => item.text)).toEqual(["tea"]);
    expect(saved.length).toBe(1);
  });

  it("is from a device on the roster", () => {
    const { peer } = peerAt("phone", { roster: roster("phone", "tablet") });
    peer.receive("tablet", { kind: "state", state: tabletList(), reply: false });
    expect(peer.items().map((item) => item.text)).toEqual(["tea"]);
  });

  it("is not from a device that is not, whether it sends a whole list, a slice, or asks for an answer", () => {
    const { peer, sent, saved } = peerAt("phone", { roster: roster("phone", "laptop") });
    const state = tabletList();
    peer.receive("tablet", { kind: "state", state, reply: true });
    peer.receive("tablet", { kind: "slice", count: 8, buckets: [0, 1, 2, 3, 4, 5, 6, 7], state });
    expect(peer.items()).toEqual([]);
    expect(saved).toEqual([]);
    expect(sent).toEqual([]);
    expect(peer.seenBy("tablet").size).toBe(0);
    expect(peer.devices()).toEqual([]);
  });

  it("is not from a device that is joining, until it has a roster with the sender and itself on it", () => {
    const { peer } = peerAt("tablet", { joining: true });
    const phone = peerAt("phone");
    phone.peer.add("milk");
    peer.receive("phone", { kind: "state", state: phone.peer.state, reply: false });
    expect(peer.items()).toEqual([]);
    // A roster that does not have the tablet on it is not enough.
    peer.receive("phone", { kind: "roster", roster: roster("phone"), reply: false });
    peer.receive("phone", { kind: "state", state: phone.peer.state, reply: false });
    expect(peer.items()).toEqual([]);
    peer.receive("phone", { kind: "roster", roster: roster("phone", "tablet"), reply: false });
    peer.receive("phone", { kind: "state", state: phone.peer.state, reply: false });
    expect(peer.items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("is not from a device that is on the roster when this device is not on it itself", () => {
    const { peer } = peerAt("tablet", { roster: roster("phone") });
    const phone = peerAt("phone");
    phone.peer.add("milk");
    peer.receive("phone", { kind: "state", state: phone.peer.state, reply: false });
    expect(peer.items()).toEqual([]);
  });

  it("is turned away from a device that does not count even when it is the first thing a device with a roster hears", () => {
    const { peer } = peerAt("phone", { roster: roster("phone") });
    peer.receive("tablet", { kind: "state", state: tabletList(), reply: false });
    expect(peer.items()).toEqual([]);
    expect(peer.members()).toEqual(["phone"]);
  });
});

describe("a notice from a device that does not count", () => {
  function phoneWithARemoval(options: PeerOptions) {
    const phone = peerAt("phone", options);
    const milk = phone.peer.add("milk");
    phone.peer.remove(milk);
    return { phone, tag: [...phone.peer.state.items.removed][0] as string };
  }

  it("shows nothing about a removal, though one from a device that does count does", () => {
    const { phone, tag } = phoneWithARemoval({ roster: roster("phone", "laptop") });
    const rosterDigestOfPair = rosterDigest(roster("phone", "laptop"));
    phone.peer.receive("stranger", { kind: "cleared", tags: [tag], rosterDigest: rosterDigestOfPair });
    expect(phone.peer.holdersOfRemoval(tag)).toEqual([]);
    phone.peer.receive("laptop", { kind: "cleared", tags: [tag], rosterDigest: rosterDigestOfPair });
    expect(phone.peer.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("is believed from anyone by a device that has no roster, as it was", () => {
    const { phone, tag } = phoneWithARemoval({});
    phone.peer.receive("stranger", { kind: "cleared", tags: [tag] });
    expect(phone.peer.holdersOfRemoval(tag)).toEqual(["stranger"]);
  });
});

describe("PeerOptions.onJoinRequest", () => {
  it("hears the name of a device that is not on the roster when it greets a device that is", () => {
    const heard: string[] = [];
    const { peer } = peerAt("phone", { roster: roster("phone"), onJoinRequest: (device) => heard.push(device) });
    peer.receive("tablet", { kind: "hello", digest: OTHER });
    peer.receive("tablet", { kind: "hello", digest: OTHER });
    expect(heard).toEqual(["tablet", "tablet"]);
  });

  it("is not called for a device that is on the roster, or for a state, a summary or a roster message", () => {
    const heard: string[] = [];
    const { peer } = peerAt("phone", { roster: roster("phone", "laptop"), onJoinRequest: (device) => heard.push(device) });
    peer.receive("laptop", { kind: "hello", digest: OTHER, rosterDigest: rosterDigest(roster("phone", "laptop")) });
    peer.receive("tablet", { kind: "state", state: tabletList(), reply: false });
    peer.receive("tablet", { kind: "summary", digest: OTHER, count: 8, digests: "0".repeat(8 * 14) });
    peer.receive("tablet", { kind: "roster", roster: roster("tablet"), reply: false });
    expect(heard).toEqual([]);
  });

  it("is not heard by a device that is not on the roster, since it could not admit anyone, nor by one with no roster", () => {
    const heard: string[] = [];
    const settings = { onJoinRequest: (device: string) => heard.push(device) };
    peerAt("phone", { ...settings, roster: roster("laptop") }).peer.receive("tablet", { kind: "hello", digest: OTHER });
    peerAt("phone", settings).peer.receive("tablet", { kind: "hello", digest: OTHER });
    peerAt("phone", { ...settings, joining: true }).peer.receive("tablet", { kind: "hello", digest: OTHER });
    expect(heard).toEqual([]);
  });

  it("lets whoever hears it admit the device, and the list then goes to it on its next greeting", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone"), onJoinRequest: (device) => peer.admit(device) });
    peer.add("milk");
    peer.receive("tablet", { kind: "hello", digest: OTHER });
    expect(peer.members()).toEqual(["phone", "tablet"]);
    sent.length = 0;
    peer.receive("tablet", { kind: "hello", digest: OTHER, rosterDigest: rosterDigest(roster("phone", "tablet")) });
    expect(kinds(sent)).toEqual(["state"]);
  });
});
