import { describe, expect, it } from "vitest";
import { bucketCount, bucketDigests } from "../src/buckets";
import { HybridClock } from "../src/clock";
import { emptyFrontier, frontierOf, observe, sameFrontier } from "../src/frontier";
import { Peer, type SyncMessage } from "../src/peer";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, options);
}

/** Two peers whose messages go into a queue that `flush` hands over, until nothing is left to send. */
function pair(wall = 1_000, options: ConstructorParameters<typeof Peer>[3] = {}) {
  const queue: Array<{ from: string; to: string; message: SyncMessage }> = [];
  const make = (id: string, at: number) =>
    new Peer(id, new HybridClock(id, () => at), (to, message) => queue.push({ from: id, to, message }), options);
  const peers = { phone: make("phone", wall), laptop: make("laptop", wall + 1_000) } as Record<string, Peer>;
  const flush = () => {
    let steps = 0;
    while (queue.length > 0) {
      const next = queue.shift()!;
      peers[next.to]?.receive(next.from, next.message);
      if (++steps > 1_000) throw new Error("the peers did not settle");
    }
  };
  return { phone: peers.phone!, laptop: peers.laptop!, flush, queue };
}

describe("what a Peer learns from a hello", () => {
  it("learns that a device that has the same checklist holds all of it", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    phone.receive("laptop", { kind: "hello", digest: phone.digest() });
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(phone.state))).toBe(true);
  });

  it("learns the stamps the checklist shows, and not those this device's frontier remembers beyond it", () => {
    // This device once held a stamp of the laptop's that a newer write has since replaced. The laptop,
    // which has the same checklist, need not hold it, so the view may not say it does.
    const ghost = { wall: 9_000, counter: 0, node: "tablet" };
    const phone = peerAt("phone", 1_000, { frontier: observe(emptyFrontier(), ghost) });
    phone.add("milk");
    expect(phone.frontier.get("tablet")).toEqual(ghost);
    phone.receive("laptop", { kind: "hello", digest: phone.digest() });
    expect(phone.seenBy("laptop").has("tablet")).toBe(false);
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(phone.state))).toBe(true);
  });

  it("learns nothing from a hello with another checklist's fingerprint", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    phone.receive("laptop", { kind: "hello", digest: "00000000000000" });
    expect(phone.seenBy("laptop").size).toBe(0);
  });

  it("learns nothing from a hello that was for the checklist this device had before its last change", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    const before = phone.digest();
    phone.add("eggs");
    phone.receive("laptop", { kind: "hello", digest: before });
    expect(phone.seenBy("laptop").size).toBe(0);
  });

  it("does not take a view back when a later hello is for a checklist that holds less", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    phone.receive("laptop", { kind: "hello", digest: phone.digest() });
    const view = phone.seenBy("laptop");
    phone.receive("laptop", { kind: "hello", digest: "00000000000000" });
    expect(phone.seenBy("laptop")).toBe(view);
  });

  it("answers an equal hello with nothing, as before", () => {
    const { phone, laptop, queue } = pair();
    phone.add("milk");
    laptop.receive("phone", { kind: "hello", digest: laptop.digest() });
    expect(queue).toEqual([]);
    phone.hello("laptop");
    expect(queue.length).toBe(1);
  });
});

describe("what a Peer learns from a summary", () => {
  const long = () => {
    const phone = peerAt("phone", 1_000, { wholeStateUpTo: 2 });
    for (let i = 0; i < 6; i++) phone.add(`item ${i}`);
    return phone;
  };
  const summaryOf = (peer: Peer): SyncMessage => {
    const count = bucketCount(peer.items().length);
    return { kind: "summary", digest: peer.digest(), count, digests: bucketDigests(peer.state, count) };
  };

  it("learns that a device whose summary is the same as this device's own holds all of it", () => {
    const phone = long();
    phone.receive("laptop", summaryOf(phone));
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(phone.state))).toBe(true);
  });

  it("learns nothing from a summary of a different checklist", () => {
    const phone = long();
    const other = peerAt("other", 2_000, { wholeStateUpTo: 2 });
    for (let i = 0; i < 6; i++) other.add(`other ${i}`);
    phone.receive("laptop", summaryOf(other));
    expect(phone.seenBy("laptop").size).toBe(0);
  });

  it("learns nothing from a summary that does not make sense", () => {
    const phone = long();
    phone.receive("laptop", { kind: "summary", digest: phone.digest(), count: 3, digests: "short" });
    expect(phone.seenBy("laptop").size).toBe(0);
  });
});

describe("two Peers that sync with each other", () => {
  it("each learn the other holds what they hold once they have heard each other with equal checklists", () => {
    const { phone, laptop, flush } = pair();
    phone.add("milk");
    laptop.add("eggs");
    phone.hello("laptop");
    flush();
    // They are equal now. The phone has heard the laptop's state, and the laptop the phone's.
    expect(phone.digest()).toBe(laptop.digest());
    // A greeting from each tells the other that they are equal.
    laptop.hello("phone");
    phone.hello("laptop");
    flush();
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(phone.state))).toBe(true);
    expect(sameFrontier(laptop.seenBy("phone"), frontierOf(laptop.state))).toBe(true);
  });

  it("do not learn that the other has caught up until the other speaks again", () => {
    const { phone, laptop, flush } = pair();
    phone.add("milk");
    phone.hello("laptop");
    flush();
    expect(phone.digest()).toBe(laptop.digest());
    // The laptop has the phone's milk now, but the phone has only heard the laptop's empty state.
    expect(phone.seenBy("laptop").size).toBe(0);
    // The laptop does not know that the phone has it, either: it was told only what it lacked.
    expect([...laptop.seenBy("phone").keys()]).toEqual(["phone"]);
    laptop.hello("phone");
    flush();
    expect([...phone.seenBy("laptop").keys()]).toEqual(["phone"]);
  });
});
