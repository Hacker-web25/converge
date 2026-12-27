import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type RefusedBy, type SyncMessage } from "../src/peer";

const NOW = 1_000_000;
const HOUR = 3_600_000;

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

function device(id: string, wall: number, maxDrift?: number) {
  const sent: Sent[] = [];
  const told: RefusedBy[] = [];
  const clock = new HybridClock(id, () => wall, maxDrift === undefined ? {} : { maxDrift });
  const peer = new Peer(id, clock, (to, message) => sent.push({ to, message }), { onRefusedBy: (r) => told.push(r) });
  return { peer, sent, told };
}

/** Everything one device sends the other, delivered in order, until neither has anything left to send. */
function exchange(a: ReturnType<typeof device>, aId: string, b: ReturnType<typeof device>, bId: string): void {
  for (let round = 0; round < 20; round += 1) {
    const fromA = a.sent.splice(0);
    const fromB = b.sent.splice(0);
    if (fromA.length === 0 && fromB.length === 0) return;
    for (const { message } of fromA) b.peer.receive(aId, message);
    for (const { message } of fromB) a.peer.receive(bId, message);
  }
  throw new Error("the two devices never stopped sending");
}

describe("Peer telling the sender it was refused", () => {
  it("sends one refused message to the device whose checklist it refused", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW, 60_000);
    home.peer.receive("ahead", { kind: "state", state: ahead.peer.state, reply: true });
    expect(home.sent).toEqual([{ to: "ahead", message: { kind: "refused", aheadBy: HOUR, limit: 60_000 } }]);
  });

  it("passes what it is told to onRefusedBy, with who said it", () => {
    const home = device("home", NOW);
    home.peer.receive("laptop", { kind: "refused", aheadBy: 5_000, limit: 1_000 });
    expect(home.told).toEqual([{ by: "laptop", aheadBy: 5_000, limit: 1_000 }]);
  });

  it("does not answer a refused message, so two devices cannot refuse each other for ever", () => {
    const home = device("home", NOW);
    home.peer.receive("laptop", { kind: "refused", aheadBy: 5_000, limit: 1_000 });
    expect(home.sent).toEqual([]);
  });

  it("does nothing else with a refused message", () => {
    const home = device("home", NOW);
    home.peer.add("eggs");
    const before = home.peer.state;
    home.peer.receive("laptop", { kind: "refused", aheadBy: 5_000, limit: 1_000 });
    expect(home.peer.state).toBe(before);
  });

  it("is fine with no one listening", () => {
    const clock = new HybridClock("home", () => NOW);
    const peer = new Peer("home", clock, () => undefined);
    expect(() => peer.receive("laptop", { kind: "refused", aheadBy: 5_000, limit: 1_000 })).not.toThrow();
  });

  it("lets a device with a clock an hour ahead learn, from a greeting, that the others refuse it", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW, 60_000);
    home.peer.add("eggs");
    ahead.peer.hello("home");
    exchange(ahead, "ahead", home, "home");
    expect(ahead.told.length).toBeGreaterThan(0);
    expect(ahead.told[0]).toEqual({ by: "home", aheadBy: HOUR, limit: 60_000 });
    // The device that is ahead takes in everything from the one behind; the other way round is refused.
    expect(ahead.peer.items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
    expect(home.peer.items().map((item) => item.text)).toEqual(["eggs"]);
  });

  it("says nothing to a device whose clock is within the limit", () => {
    const near = device("near", NOW + 30_000);
    near.peer.add("milk");
    const home = device("home", NOW, 60_000);
    home.peer.add("eggs");
    near.peer.hello("home");
    exchange(near, "near", home, "home");
    expect(near.told).toEqual([]);
    expect(home.peer.items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
    expect(near.peer.items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
  });
});
