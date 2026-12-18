import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer } from "../src/peer";

function makePeer(id = "phone", wall = 1_000): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {});
}

describe("Peer local edits", () => {
  it("starts with an empty list", () => {
    expect(makePeer().items()).toEqual([]);
  });

  it("adds items and returns their ids", () => {
    const peer = makePeer();
    const milk = peer.add("milk");
    const eggs = peer.add("eggs");
    expect(milk).not.toBe(eggs);
    expect(peer.items()).toEqual([
      { id: milk, text: "milk", done: false },
      { id: eggs, text: "eggs", done: false },
    ]);
  });

  it("edits text and ticks items", () => {
    const peer = makePeer();
    const id = peer.add("milk");
    peer.setText(id, "oat milk");
    peer.setDone(id, true);
    expect(peer.items()).toEqual([{ id, text: "oat milk", done: true }]);
  });

  it("removes and restores items", () => {
    const peer = makePeer();
    const id = peer.add("milk");
    peer.remove(id);
    expect(peer.items()).toEqual([]);
    peer.restore(id);
    expect(peer.items()).toEqual([{ id, text: "milk", done: false }]);
  });

  it("refuses to edit an item it has never seen", () => {
    expect(() => makePeer().setText("1:0:ghost", "x")).toThrow("unknown item: 1:0:ghost");
    expect(() => makePeer().setDone("1:0:ghost", true)).toThrow("unknown item: 1:0:ghost");
    expect(() => makePeer().restore("1:0:ghost")).toThrow("unknown item: 1:0:ghost");
  });

  it("keeps each peer's list separate until something syncs them", () => {
    const phone = makePeer("phone");
    const laptop = makePeer("laptop");
    phone.add("milk");
    expect(laptop.items()).toEqual([]);
  });

  it("has a digest that changes with every kind of edit", () => {
    const peer = makePeer();
    const seen = new Set([peer.digest()]);
    const id = peer.add("milk");
    seen.add(peer.digest());
    peer.setText(id, "oat milk");
    seen.add(peer.digest());
    peer.setDone(id, true);
    seen.add(peer.digest());
    peer.remove(id);
    seen.add(peer.digest());
    expect(seen.size).toBe(5);
  });

  it("gives two peers with equal lists the same digest only when their states are equal", () => {
    const one = makePeer("phone");
    const two = makePeer("phone");
    expect(one.digest()).toBe(two.digest());
    one.add("milk");
    two.add("milk");
    // Same wall time and node, so the same stamps: the states really are equal.
    expect(one.digest()).toBe(two.digest());
    two.add("eggs");
    expect(one.digest()).not.toBe(two.digest());
  });
});
