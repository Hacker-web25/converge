import { describe, expect, it } from "vitest";
import { itemsInBuckets } from "../src/buckets";
import { HybridClock } from "../src/clock";
import { dominates, frontierOf, sameFrontier, type Frontier } from "../src/frontier";
import { MAX_VIEWS, Peer, type SyncMessage } from "../src/peer";
import type { ChecklistState } from "../src/checklist";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, options);
}

const state = (state: ChecklistState, reply = false): SyncMessage => ({ kind: "state", state, reply });

describe("what a Peer learns about another device from a state", () => {
  it("knows nothing about a device that has sent nothing", () => {
    const phone = peerAt("phone", 1_000);
    expect(phone.seenBy("laptop").size).toBe(0);
  });

  it("learns that the sender holds every stamp in what it sent", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", state(laptop.state));
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(laptop.state))).toBe(true);
  });

  it("learns the stamps of a third device from what the sender holds of it", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    const tablet = peerAt("tablet", 3_000);
    tablet.add("tea");
    laptop.receive("tablet", state(tablet.state));
    laptop.add("eggs");
    phone.receive("laptop", state(laptop.state));
    expect([...phone.seenBy("laptop").keys()].sort()).toEqual(["laptop", "tablet"]);
    // and nothing about the tablet itself, which has not spoken
    expect(phone.seenBy("tablet").size).toBe(0);
  });

  it("keeps a view of each device apart", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    const tablet = peerAt("tablet", 3_000);
    laptop.add("eggs");
    tablet.add("tea");
    phone.receive("laptop", state(laptop.state));
    phone.receive("tablet", state(tablet.state));
    expect([...phone.seenBy("laptop").keys()]).toEqual(["laptop"]);
    expect([...phone.seenBy("tablet").keys()]).toEqual(["tablet"]);
  });

  it("only moves a view forward: an older state does not take back what a newer one showed", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    const eggs = laptop.add("eggs");
    const older = laptop.state;
    laptop.setText(eggs, "free range eggs");
    phone.receive("laptop", state(laptop.state));
    const after = phone.seenBy("laptop");
    phone.receive("laptop", state(older));
    expect(phone.seenBy("laptop")).toBe(after);
  });

  it("learns from a state it refuses for its clock: the sender holds it all the same", () => {
    const refusals: string[] = [];
    const phone = new Peer("phone", new HybridClock("phone", () => 1_000, { maxDrift: 1_000 }), () => {}, {
      onRefuse: (refusal) => refusals.push(refusal.from),
    });
    const far = peerAt("laptop", 1_000 + 60_000);
    far.add("eggs");
    phone.receive("laptop", state(far.state));
    expect(refusals).toEqual(["laptop"]);
    expect(phone.items()).toEqual([]);
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(far.state))).toBe(true);
  });

  it("learns from a state that asks for an answer, and from the pieces of one", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", state(laptop.state, true));
    expect(phone.seenBy("laptop").size).toBe(1);
  });

  it("learns from a slice, whose items the sender holds", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    for (let i = 0; i < 5; i++) laptop.add(`item ${i}`);
    const slice = itemsInBuckets(laptop.state, 2, [0]);
    phone.receive("laptop", { kind: "slice", count: 2, buckets: [0], state: slice });
    expect(sameFrontier(phone.seenBy("laptop"), frontierOf(slice))).toBe(true);
    expect(dominates(frontierOf(laptop.state), phone.seenBy("laptop"))).toBe(true);
  });

  it("learns nothing from a message that comes with its own name on it", () => {
    const phone = peerAt("phone", 1_000);
    const twin = peerAt("phone", 2_000);
    twin.add("eggs");
    phone.receive("phone", state(twin.state));
    expect(phone.seenBy("phone").size).toBe(0);
  });
});

describe("how many views a Peer keeps", () => {
  /** A checklist with one item that was written by a device called `author`. */
  const writtenBy = (author: string) => {
    const peer = peerAt(author, 2_000);
    peer.add(`from ${author}`);
    return peer.state;
  };

  it("keeps at most `maxViews` of devices it holds no stamps from", () => {
    const phone = peerAt("phone", 1_000, { maxViews: 2 });
    const relayed = writtenBy("origin");
    for (const name of ["a", "b", "c"]) phone.receive(name, state(relayed));
    expect(phone.seenBy("a").size).toBe(1);
    expect(phone.seenBy("b").size).toBe(1);
    expect(phone.seenBy("c").size).toBe(0);
  });

  it("goes on updating the views it has when it is full", () => {
    const phone = peerAt("phone", 1_000, { maxViews: 1 });
    const origin = peerAt("origin", 2_000);
    origin.add("one");
    phone.receive("a", state(origin.state));
    origin.add("two");
    phone.receive("a", state(origin.state));
    expect(sameFrontier(phone.seenBy("a"), frontierOf(origin.state))).toBe(true);
  });

  it("always has room for a device whose stamps it holds, however many views it has", () => {
    const phone = peerAt("phone", 1_000, { maxViews: 1 });
    phone.receive("stranger", state(writtenBy("origin")));
    expect(phone.seenBy("stranger").size).toBe(1);
    phone.receive("laptop", state(writtenBy("laptop"))); // its own stamps: it is a device this one holds something from
    expect(phone.seenBy("laptop").size).toBe(1);
    phone.receive("tablet", state(writtenBy("laptop"))); // someone else's stamps under a name nothing else shows
    expect(phone.seenBy("tablet").size).toBe(0);
  });

  it("keeps no views at all when `maxViews` is 0, except of devices it holds stamps from", () => {
    const phone = peerAt("phone", 1_000, { maxViews: 0 });
    phone.receive("a", state(writtenBy("a")));
    expect(phone.seenBy("a").size).toBe(1);
    phone.receive("b", state(writtenBy("c")));
    expect(phone.seenBy("b").size).toBe(0);
  });

  it("refuses a limit that is not a whole number, 0 or more", () => {
    for (const bad of [-1, 1.5, Number.NaN, Infinity]) {
      expect(() => peerAt("phone", 1_000, { maxViews: bad })).toThrow(RangeError);
    }
  });

  it("defaults to a hundred", () => {
    expect(MAX_VIEWS).toBe(100);
  });
});

describe("telling whoever is watching that a view grew", () => {
  function watched() {
    const heard: Array<[string, number]> = [];
    const phone = peerAt("phone", 1_000, { onView: (device, view) => heard.push([device, view.size]) });
    return { phone, heard };
  }

  it("is called with the device and its view when a view is first made", () => {
    const { phone, heard } = watched();
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", state(laptop.state));
    expect(heard).toEqual([["laptop", 1]]);
  });

  it("is called when a view that exists grows, and not when a message shows nothing new", () => {
    const { phone, heard } = watched();
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", state(laptop.state));
    phone.receive("laptop", state(laptop.state));
    expect(heard.length).toBe(1);
    laptop.add("tea");
    phone.receive("laptop", state(laptop.state));
    expect(heard.length).toBe(2);
  });

  it("is called for a device that is first heard of with a checklist that holds nothing", () => {
    const { phone, heard } = watched();
    phone.receive("laptop", state(peerAt("laptop", 2_000).state));
    expect(heard).toEqual([["laptop", 0]]);
  });

  it("is not called for a device it keeps no view of", () => {
    const heard: string[] = [];
    const phone = peerAt("phone", 1_000, { maxViews: 0, onView: (device) => heard.push(device) });
    const origin = peerAt("origin", 2_000);
    origin.add("eggs");
    phone.receive("stranger", state(origin.state));
    expect(heard).toEqual([]);
  });

  it("is called with the view it then holds", () => {
    const seen: Frontier[] = [];
    const phone = peerAt("phone", 1_000, { onView: (_device, view) => seen.push(view) });
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", state(laptop.state));
    expect(seen[0]).toBe(phone.seenBy("laptop"));
  });
});
