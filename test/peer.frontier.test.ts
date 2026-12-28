import { describe, expect, it } from "vitest";
import { addItem, emptyChecklist, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { frontierOf, sameFrontier, type Frontier } from "../src/frontier";
import { compareHlc, type Hlc } from "../src/hlc";
import { Peer, type SyncMessage } from "../src/peer";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}, maxDrift?: number): Peer {
  const clock = new HybridClock(id, () => wall, maxDrift === undefined ? {} : { maxDrift });
  return new Peer(id, clock, () => {}, options);
}

function stateMessage(state: ChecklistState): SyncMessage {
  return { kind: "state", state, reply: false };
}

describe("a Peer's frontier", () => {
  it("is empty before the device holds anything", () => {
    expect(peerAt("phone", 1_000).frontier.size).toBe(0);
  });

  it("holds the device's newest stamp after it adds an item, and moves on with every edit", () => {
    const phone = peerAt("phone", 1_000);
    const milk = phone.add("milk");
    expect(phone.frontier.get("phone")).toEqual({ wall: 1_000, counter: 3, node: "phone" });
    phone.setText(milk, "oat milk");
    expect(phone.frontier.get("phone")).toEqual({ wall: 1_000, counter: 4, node: "phone" });
    phone.setDone(milk, true);
    expect(phone.frontier.get("phone")).toEqual({ wall: 1_000, counter: 5, node: "phone" });
  });

  it("is not changed by a removal, which makes no new stamp, and moves on with a restore", () => {
    const phone = peerAt("phone", 1_000);
    const milk = phone.add("milk");
    const before = phone.frontier;
    phone.remove(milk);
    expect(phone.frontier).toBe(before);
    phone.restore(milk);
    expect(phone.frontier.get("phone")).toEqual({ wall: 1_000, counter: 4, node: "phone" });
  });

  it("takes in the stamps of a checklist received from another device", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", stateMessage(laptop.state));
    expect(phone.frontier.get("laptop")).toEqual({ wall: 2_000, counter: 3, node: "laptop" });
    expect([...phone.frontier.keys()].sort()).toEqual(["laptop"]);
  });

  it("is not changed by a message that adds nothing", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", stateMessage(laptop.state));
    const before = phone.frontier;
    phone.receive("laptop", stateMessage(laptop.state));
    expect(phone.frontier).toBe(before);
  });

  it("does not forget a stamp whose write was replaced by a newer one from another device", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    const milk = phone.add("milk");
    laptop.receive("phone", stateMessage(phone.state));
    phone.setText(milk, "oat milk"); // the phone's newest stamp, in the text register
    laptop.setText(milk, "soy milk"); // written later, so it replaces it
    const newestOfPhone = phone.frontier.get("phone") as Hlc;
    phone.receive("laptop", stateMessage(laptop.state));
    expect(phone.items()[0]?.text).toBe("soy milk");
    // The stamp is gone from the checklist, so the checklist alone would put the frontier back...
    expect(compareHlc(frontierOf(phone.state).get("phone") as Hlc, newestOfPhone)).toBeLessThan(0);
    // ...but the device held it, and says so.
    expect(phone.frontier.get("phone")).toEqual(newestOfPhone);
  });

  it("is never behind the checklist and never loses a stamp it had, over a run of edits and messages", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    let previous: Frontier = phone.frontier;
    for (let round = 0; round < 20; round++) {
      const id = phone.items()[0]?.id ?? phone.add("milk");
      phone.setText(id, `milk ${round}`);
      laptop.receive("phone", stateMessage(phone.state));
      if (laptop.items()[0]) laptop.setText(laptop.items()[0]?.id as string, `eggs ${round}`);
      phone.receive("laptop", stateMessage(laptop.state));
      for (const [node, stamp] of previous) {
        expect(compareHlc(phone.frontier.get(node) as Hlc, stamp), `round ${round}`).toBeGreaterThanOrEqual(0);
      }
      for (const [node, stamp] of frontierOf(phone.state)) {
        expect(compareHlc(phone.frontier.get(node) as Hlc, stamp), `round ${round}`).toBeGreaterThanOrEqual(0);
      }
      previous = phone.frontier;
    }
  });

  it("is not changed by a checklist that is refused because its stamps are too far ahead of the clock", () => {
    const phone = peerAt("phone", 1_000, {}, 60_000);
    phone.add("milk");
    const before = phone.frontier;
    const far = addItem(emptyChecklist(), new HybridClock("far", () => 10_000_000), "eggs").state;
    phone.receive("far", stateMessage(far));
    expect(phone.frontier).toBe(before);
    expect(phone.frontier.has("far")).toBe(false);
  });
});

describe("a Peer's onChange with a frontier", () => {
  it("is given the checklist and the frontier together, before either takes effect", () => {
    const seen: { state: ChecklistState; frontier: Frontier; heldState: ChecklistState; heldFrontier: Frontier }[] = [];
    const holder: { peer?: Peer } = {};
    const clock = new HybridClock("phone", () => 1_000);
    const peer = new Peer("phone", clock, () => {}, {
      onChange: (state, frontier) => {
        const current = holder.peer as Peer;
        seen.push({ state, frontier, heldState: current.state, heldFrontier: current.frontier });
      },
    });
    holder.peer = peer;
    peer.add("milk");
    expect(seen).toHaveLength(1);
    const [call] = seen;
    expect(call?.heldFrontier.size).toBe(0);
    expect(call?.frontier.get("phone")).toEqual({ wall: 1_000, counter: 3, node: "phone" });
    expect(call?.state).toBe(peer.state);
    expect(call?.frontier).toBe(peer.frontier);
  });

  it("leaves both the checklist and the frontier as they were when it throws", () => {
    let fail = false;
    const peer = peerAt("phone", 1_000, {
      onChange: () => {
        if (fail) throw new Error("disk full");
      },
    });
    peer.add("milk");
    const [state, frontier] = [peer.state, peer.frontier];
    fail = true;
    expect(() => peer.add("eggs")).toThrow("disk full");
    expect(peer.state).toBe(state);
    expect(peer.frontier).toBe(frontier);
  });

  it("is not called for a message that changes nothing", () => {
    let calls = 0;
    const phone = peerAt("phone", 1_000, { onChange: () => void calls++ });
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("laptop", stateMessage(laptop.state));
    phone.receive("laptop", stateMessage(laptop.state));
    expect(calls).toBe(1);
  });

  it("gives a frontier that is the same as the peer's after every change, over a run", () => {
    const calls: Frontier[] = [];
    const phone = peerAt("phone", 1_000, { onChange: (_state, frontier) => void calls.push(frontier) });
    const id = phone.add("milk");
    phone.setText(id, "oat milk");
    phone.setDone(id, true);
    expect(calls).toHaveLength(3);
    expect(sameFrontier(calls[2] as Frontier, phone.frontier)).toBe(true);
  });
});
