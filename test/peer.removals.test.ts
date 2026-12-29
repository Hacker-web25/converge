import { describe, expect, it } from "vitest";
import { bucketDigests, itemsInBuckets } from "../src/buckets";
import type { ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { Peer, type SyncMessage } from "../src/peer";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}, maxDrift?: number): Peer {
  const clock = new HybridClock(id, () => wall, maxDrift === undefined ? {} : { maxDrift });
  return new Peer(id, clock, () => {}, options);
}

const state = (checklist: ChecklistState, reply = false): SyncMessage => ({ kind: "state", state: checklist, reply });

/**
 * Two devices that hold "milk", which the second one has removed. The first has been sent the whole
 * list, removal and all, and the second has not been heard from.
 */
function milkRemovedOnTheLaptop() {
  const phone = peerAt("phone", 1_000);
  const laptop = peerAt("laptop", 1_000);
  const milk = phone.add("milk");
  laptop.receive("phone", state(phone.state));
  laptop.remove(milk);
  const tag = [...laptop.state.items.removed][0] as string;
  phone.receive("laptop", state(laptop.state));
  return { phone, laptop, tag };
}

describe("what a Peer learns of the removals other devices hold", () => {
  it("knows of no device that holds a removal until one shows it", () => {
    const { tag } = milkRemovedOnTheLaptop();
    const alone = peerAt("alone", 1_000);
    expect(alone.holdersOfRemoval(tag)).toEqual([]);
  });

  it("learns that the sender of a state holds the removals in it", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    expect(phone.state.items.removed.has(tag)).toBe(true);
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("does not count itself", () => {
    const { phone, laptop, tag } = milkRemovedOnTheLaptop();
    expect(phone.holdersOfRemoval(tag)).not.toContain("phone");
    expect(laptop.holdersOfRemoval(tag)).not.toContain("laptop");
  });

  it("learns the same from a slice", () => {
    const { laptop, tag } = milkRemovedOnTheLaptop();
    const tablet = peerAt("tablet", 1_000);
    const everything = [0, 1, 2, 3, 4, 5, 6, 7];
    tablet.receive("laptop", { kind: "slice", count: 8, buckets: everything, state: itemsInBuckets(laptop.state, 8, everything) });
    expect(tablet.state.items.removed.has(tag)).toBe(true);
    expect(tablet.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("learns that a device holds every removal this one does when its greeting has the same fingerprint", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
    phone.receive("tablet", { kind: "hello", digest: phone.digest() });
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop", "tablet"]);
  });

  it("learns nothing from a greeting with another fingerprint", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    phone.receive("tablet", { kind: "hello", digest: "0".repeat(14) });
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("learns the same from a summary that has the same fingerprints", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    phone.receive("tablet", { kind: "summary", digest: phone.digest(), count: 8, digests: bucketDigests(phone.state, 8) });
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop", "tablet"]);
  });

  it("learns nothing from a summary of another list", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    phone.receive("tablet", { kind: "summary", digest: "0".repeat(14), count: 8, digests: "0".repeat(8 * 14) });
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("does not take a message with its own name for a device's, which is another device sharing the name", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    phone.receive("phone", { kind: "hello", digest: phone.digest() });
    phone.receive("phone", state(phone.state));
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("keeps only removals this device holds, so a sender cannot make it remember more than its own list", () => {
    // The tablet's clock is an hour ahead and the phone allows a minute, so the phone refuses its list.
    // The tablet holds a removal all the same, but the phone does not, and has no place to put it.
    const phone = peerAt("phone", 1_000, {}, 60_000);
    const tablet = peerAt("tablet", 3_600_000);
    tablet.remove(tablet.add("tea"));
    const tag = [...tablet.state.items.removed][0] as string;
    phone.receive("tablet", state(tablet.state));
    expect(phone.state.items.removed.size).toBe(0);
    expect(phone.holdersOfRemoval(tag)).toEqual([]);
  });

  it("lists the devices by name, whatever order they were heard in", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    for (const name of ["zed", "amy", "mia"]) {
      phone.receive(name, { kind: "state", state: phone.state, reply: false });
    }
    expect(phone.holdersOfRemoval(tag)).toEqual(["amy", "laptop", "mia", "zed"]);
  });

  it("keeps a place for at most maxViews devices that have written nothing this one holds, and one for any that has", () => {
    const phone = peerAt("phone", 1_000, { maxViews: 1 });
    phone.remove(phone.add("milk"));
    const tag = [...phone.state.items.removed][0] as string;
    const laptop = peerAt("laptop", 1_000);
    laptop.receive("phone", state(phone.state));
    laptop.add("eggs");

    phone.receive("stranger-1", state(phone.state));
    phone.receive("stranger-2", state(phone.state));
    expect(phone.holdersOfRemoval(tag)).toEqual(["stranger-1"]);

    // The laptop has written something the phone holds, so it gets a place whatever the limit.
    phone.receive("laptop", state(laptop.state));
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop", "stranger-1"]);
  });

  it("is not saved: a device that starts again from its list knows of no one", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    const again = peerAt("phone", 5_000, { state: phone.state, frontier: phone.frontier });
    expect(again.state.items.removed.has(tag)).toBe(true);
    expect(again.holdersOfRemoval(tag)).toEqual([]);
  });
});

describe("what a Peer does with a fingerprint it has already learned from", () => {
  it("does not go through its removals again for the same checklist", () => {
    const { phone, tag } = milkRemovedOnTheLaptop();
    let walks = 0;
    class CountingSet extends Set<string> {
      override [Symbol.iterator](): SetIterator<string> {
        walks++;
        return super[Symbol.iterator]();
      }
    }
    const counted = new CountingSet(phone.state.items.removed);
    phone.state = { ...phone.state, items: { ...phone.state.items, removed: counted } };

    phone.receive("tablet", { kind: "hello", digest: phone.digest() });
    const first = walks;
    expect(first).toBeGreaterThan(0);
    phone.receive("tablet", { kind: "hello", digest: phone.digest() });
    phone.receive("tablet", { kind: "hello", digest: phone.digest() });
    expect(walks).toBe(first);
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop", "tablet"]);

    // A different device is learned on its own, and a change to the removals is walked again.
    phone.receive("mia", { kind: "hello", digest: phone.digest() });
    expect(walks).toBeGreaterThan(first);
  });
});

describe("how much a Peer keeps of what it learned from fingerprints", () => {
  /** What the peer has noted of the devices whose fingerprint matched its own, which is not part of its interface. */
  const noted = (peer: Peer): number => (peer as unknown as { removalSources: Map<string, unknown> }).removalSources.size;

  it("keeps nothing for a device that has no removal to show, however many names greet it", () => {
    const alone = peerAt("alone", 1_000);
    alone.add("milk");
    for (let at = 0; at < 200; at++) alone.receive(`stranger-${at}`, { kind: "hello", digest: alone.digest() });
    expect(noted(alone)).toBe(0);
  });

  it("keeps a note for no more devices than it keeps views of", () => {
    const { phone } = milkRemovedOnTheLaptop();
    const limited = peerAt("limited", 1_000, { maxViews: 3 });
    limited.state = phone.state;
    for (let at = 0; at < 200; at++) limited.receive(`stranger-${at}`, { kind: "hello", digest: limited.digest() });
    expect(noted(limited)).toBe(3);
    expect(limited.holdersOfRemoval([...limited.state.items.removed][0] as string)).toHaveLength(3);
  });
});
