import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type SyncMessage } from "../src/peer";

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

/** A peer that records everything it sends instead of using a network. */
function recordingPeer(id: string, wall = 1_000) {
  const sent: Sent[] = [];
  const peer = new Peer(id, new HybridClock(id, () => wall), (to, message) => {
    sent.push({ to, message });
  });
  return { peer, sent };
}

describe("hello", () => {
  it("sends the peer's digest to the device it names", () => {
    const { peer, sent } = recordingPeer("phone");
    peer.add("milk");
    peer.hello("laptop");
    expect(sent).toEqual([{ to: "laptop", message: { kind: "hello", digest: peer.digest() } }]);
  });

  it("sends only a digest, never the checklist itself", () => {
    const { peer, sent } = recordingPeer("phone");
    for (let i = 0; i < 50; i++) peer.add(`item ${i}`);
    peer.hello("laptop");
    expect(JSON.stringify(sent[0]?.message).length).toBeLessThan(80);
  });

  it("does nothing when the hello carries the same digest", () => {
    const { peer, sent } = recordingPeer("laptop");
    peer.add("milk");
    peer.receive("phone", { kind: "hello", digest: peer.digest() });
    expect(sent).toEqual([]);
  });

  it("does nothing when two empty devices greet each other", () => {
    const phone = recordingPeer("phone");
    const laptop = recordingPeer("laptop");
    laptop.peer.receive("phone", { kind: "hello", digest: phone.peer.digest() });
    expect(laptop.sent).toEqual([]);
  });

  it("answers a hello with a different digest by sending its whole state and asking for the sender's", () => {
    const phone = recordingPeer("phone");
    const laptop = recordingPeer("laptop");
    laptop.peer.add("eggs");
    laptop.peer.receive("phone", { kind: "hello", digest: phone.peer.digest() });
    expect(laptop.sent).toEqual([
      { to: "phone", message: { kind: "state", state: laptop.peer.state, reply: true } },
    ]);
  });

  it("answers even when its own checklist is empty but the sender's is not", () => {
    const phone = recordingPeer("phone");
    const laptop = recordingPeer("laptop");
    phone.peer.add("milk");
    laptop.peer.receive("phone", { kind: "hello", digest: phone.peer.digest() });
    expect(laptop.sent).toHaveLength(1);
    expect(laptop.sent[0]?.message).toMatchObject({ kind: "state", reply: true });
  });

  it("answers the device that sent the hello, whoever that is", () => {
    const { peer, sent } = recordingPeer("laptop");
    peer.add("eggs");
    peer.receive("tablet", { kind: "hello", digest: "not-the-same" });
    expect(sent.map((s) => s.to)).toEqual(["tablet"]);
  });

  it("does not change its own checklist when it receives a hello", () => {
    const { peer } = recordingPeer("laptop");
    peer.add("eggs");
    const before = peer.state;
    peer.receive("phone", { kind: "hello", digest: "different" });
    expect(peer.state).toBe(before);
  });
});
