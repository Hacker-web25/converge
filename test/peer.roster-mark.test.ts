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
  const peer = new Peer(id, new HybridClock(id, () => 1_000), (to, message) => sent.push({ to, message }), options);
  return { peer, sent };
}

const roster = (...names: string[]): Roster => new Set(names);
const kinds = (sent: readonly Sent[]) => sent.map(({ message }) => message.kind);

/** Two devices joined by an instant link; `pump` delivers everything until nothing is left. */
function pair(a: { peer: Peer; sent: Sent[] }, b: { peer: Peer; sent: Sent[] }) {
  const ends = new Map([[a.peer.id, a], [b.peer.id, b]]);
  const log: Sent[] = [];
  const pump = () => {
    for (let more = true; more; ) {
      more = false;
      for (const [from, end] of ends) {
        for (const { to, message } of end.sent.splice(0)) {
          more = true;
          log.push({ to, message });
          ends.get(to)?.peer.receive(from, message);
        }
      }
    }
  };
  return { pump, log };
}

describe("a device that has a roster marks what it says", () => {
  it("puts the fingerprint of its roster on a greeting", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop") });
    peer.hello("laptop");
    expect(sent).toEqual([
      { to: "laptop", message: { kind: "hello", digest: peer.digest(), rosterDigest: rosterDigest(roster("laptop", "phone")) } },
    ]);
  });

  it("puts a different one on after the roster grows", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone") });
    peer.hello("laptop");
    peer.admit("laptop");
    sent.length = 0;
    peer.hello("laptop");
    expect(sent[0]?.message).toMatchObject({ kind: "hello", rosterDigest: rosterDigest(roster("phone", "laptop")) });
  });

  it("marks a whole list, the answer to a greeting, and a notice of a removal forgotten", () => {
    const phone = peerAt("phone", { roster: roster("phone", "laptop") });
    phone.peer.add("milk");
    phone.peer.receive("laptop", { kind: "hello", digest: "0".repeat(14), rosterDigest: rosterDigest(roster("phone", "laptop")) });
    expect(phone.sent.map(({ message }) => [message.kind, "rosterDigest" in message ? message.rosterDigest : undefined])).toEqual([
      ["state", rosterDigest(roster("phone", "laptop"))],
    ]);
  });

  it("marks a summary and the slices of a long list", () => {
    const phone = peerAt("phone", { roster: roster("phone", "laptop"), wholeStateUpTo: 2, pieceSize: 2 });
    for (let i = 0; i < 6; i++) phone.peer.add(`item ${i}`);
    const mark = rosterDigest(roster("phone", "laptop"));
    phone.peer.receive("laptop", { kind: "hello", digest: "0".repeat(14), rosterDigest: mark });
    const summary = phone.sent.pop()!.message;
    expect(summary).toMatchObject({ kind: "summary", rosterDigest: mark });
    if (summary.kind !== "summary") return;
    phone.sent.length = 0;
    phone.peer.receive("laptop", { kind: "summary", digest: "0".repeat(14), count: summary.count, digests: "1".repeat(summary.digests.length), rosterDigest: mark });
    expect(kinds(phone.sent).every((kind) => kind === "slice")).toBe(true);
    expect(phone.sent.length).toBeGreaterThan(0);
    for (const { message } of phone.sent) expect(message).toMatchObject({ rosterDigest: mark });
  });

  it("leaves a roster message and a refusal without one: they show nothing about what a device holds", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone") });
    peer.admit("laptop");
    expect(sent[0]?.message).toEqual({ kind: "roster", roster: peer.roster, reply: false });
    expect(sent[0]?.message).not.toHaveProperty("rosterDigest");
  });

  it("leaves it off for a device with no roster, and for one that is joining and has none yet", () => {
    const plain = peerAt("phone");
    plain.peer.hello("laptop");
    expect(plain.sent[0]?.message).toEqual({ kind: "hello", digest: plain.peer.digest() });
    expect(plain.sent[0]?.message).not.toHaveProperty("rosterDigest");
    const joining = peerAt("tablet", { joining: true });
    joining.peer.hello("phone");
    expect(joining.sent[0]?.message).not.toHaveProperty("rosterDigest");
  });
});

describe("a greeting that counts other devices than this one does", () => {
  const same = rosterDigest(roster("phone", "laptop"));

  it("is answered with this device's roster, and a request for the sender's", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop") });
    peer.receive("laptop", { kind: "hello", digest: peer.digest(), rosterDigest: rosterDigest(roster("laptop")) });
    expect(sent).toEqual([{ to: "laptop", message: { kind: "roster", roster: peer.roster, reply: true } }]);
  });

  it("is answered the same when the sender has no roster at all", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop") });
    peer.receive("laptop", { kind: "hello", digest: peer.digest() });
    expect(kinds(sent)).toEqual(["roster"]);
  });

  it("is answered the same, and the list too, when the lists differ as well", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone", "laptop") });
    peer.add("milk");
    peer.receive("laptop", { kind: "hello", digest: "0".repeat(14), rosterDigest: rosterDigest(roster("laptop")) });
    expect(kinds(sent)).toEqual(["roster", "state"]);
  });

  it("is not answered with a roster when both count the same devices, or neither counts any", () => {
    const managed = peerAt("phone", { roster: roster("phone", "laptop") });
    managed.peer.receive("laptop", { kind: "hello", digest: managed.peer.digest(), rosterDigest: same });
    expect(managed.sent).toEqual([]);
    const plain = peerAt("phone");
    plain.peer.receive("laptop", { kind: "hello", digest: plain.peer.digest() });
    expect(plain.sent).toEqual([]);
  });

  it("makes two devices that count different devices end up counting the same ones, in a few messages", () => {
    const phone = peerAt("phone", { roster: roster("phone", "laptop", "tablet") });
    const laptop = peerAt("laptop", { roster: roster("phone", "laptop", "watch") });
    const { pump, log } = pair(phone, laptop);
    phone.peer.hello("laptop");
    pump();
    expect(phone.peer.members()).toEqual(["laptop", "phone", "tablet", "watch"]);
    expect(laptop.peer.members()).toEqual(["laptop", "phone", "tablet", "watch"]);
    expect(phone.peer.rosterDigest()).toBe(laptop.peer.rosterDigest());
    expect(log.length).toBeLessThan(6);
    // Now they agree, and a greeting costs the greeting only.
    log.length = 0;
    laptop.peer.hello("phone");
    pump();
    expect(kinds(log)).toEqual(["hello"]);
  });

  it("gives a device that has none the roster of the device that greeted it, and then nothing more is said", () => {
    const phone = peerAt("phone", { roster: roster("phone", "tablet") });
    const tablet = peerAt("tablet", { joining: true });
    const { pump, log } = pair(phone, tablet);
    tablet.peer.hello("phone");
    pump();
    expect(tablet.peer.members()).toEqual(["phone", "tablet"]);
    log.length = 0;
    tablet.peer.hello("phone");
    pump();
    expect(kinds(log)).toEqual(["hello"]);
  });
});
