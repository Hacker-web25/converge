import { describe, expect, it } from "vitest";
import { emptyChecklist, listItems, mergeChecklists, removeItem, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { canonicalForm } from "../src/digest";
import { emptyFrontier, frontierOf, observe, sameFrontier, type Frontier } from "../src/frontier";
import { compareHlc, type Hlc } from "../src/hlc";
import { Peer } from "../src/peer";

const stamp = (node: string, wall: number, counter = 0): Hlc => ({ wall, counter, node });

function peerAt(wall: number, options: ConstructorParameters<typeof Peer>[3] = {}, id = "phone", maxDrift?: number): Peer {
  const clock = new HybridClock(id, () => wall, maxDrift === undefined ? {} : { maxDrift });
  return new Peer(id, clock, () => {}, options);
}

describe("a Peer started from a saved frontier", () => {
  it("holds the frontier it was given as well as the checklist's", () => {
    const before = peerAt(10_000);
    before.add("milk");
    const saved = observe(before.frontier, stamp("tablet", 7_000, 2));
    const peer = peerAt(10_000, { state: before.state, frontier: saved });
    expect(sameFrontier(peer.frontier, saved)).toBe(true);
    expect(peer.frontier.get("tablet")).toEqual(stamp("tablet", 7_000, 2));
    expect(peer.frontier.get("phone")).toEqual(stamp("phone", 10_000, 3));
  });

  it("does not trust a frontier that is behind the checklist: it starts from the join of the two", () => {
    const before = peerAt(10_000);
    before.add("milk");
    const peer = peerAt(10_000, { state: before.state, frontier: emptyFrontier() });
    expect(sameFrontier(peer.frontier, frontierOf(before.state))).toBe(true);
    const behindByOne: Frontier = observe(emptyFrontier(), stamp("phone", 10_000, 1));
    expect(peerAt(10_000, { state: before.state, frontier: behindByOne }).frontier.get("phone")).toEqual(
      stamp("phone", 10_000, 3),
    );
  });

  it("starts with the frontier alone when there is no checklist to start from", () => {
    const frontier = observe(emptyFrontier(), stamp("phone", 9_000, 4));
    const peer = peerAt(1_000, { frontier });
    expect(sameFrontier(peer.frontier, frontier)).toBe(true);
    expect(peer.items()).toEqual([]);
  });

  it("starts empty with neither", () => {
    expect(peerAt(1_000).frontier.size).toBe(0);
  });

  it("moves the clock past the newest stamp in the frontier, though the checklist is older and the wall clock is behind", () => {
    const before = peerAt(10_000);
    before.add("milk");
    const saved = observe(before.frontier, stamp("phone", 50_000, 6));
    const clock = new HybridClock("phone", () => 1_000);
    const peer = new Peer("phone", clock, () => {}, { state: before.state, frontier: saved });
    expect(compareHlc(clock.current(), stamp("phone", 50_000, 6))).toBeGreaterThan(0);
    peer.add("eggs");
    expect(compareHlc(peer.frontier.get("phone") as Hlc, stamp("phone", 50_000, 6))).toBeGreaterThan(0);
  });

  it("moves the clock past a stamp from another device too, since it is the newest of them all that counts", () => {
    const saved = observe(observe(emptyFrontier(), stamp("phone", 2_000)), stamp("tablet", 90_000, 3));
    const clock = new HybridClock("phone", () => 1_000);
    new Peer("phone", clock, () => {}, { frontier: saved });
    expect(compareHlc(clock.current(), stamp("tablet", 90_000, 3))).toBeGreaterThan(0);
  });

  it("opens a frontier far ahead of its wall clock, whatever the limit on drift, as it opens a checklist", () => {
    const yearAhead = 1_000_000 + 365 * 24 * 3_600_000;
    const saved = observe(emptyFrontier(), stamp("phone", yearAhead));
    const clock = new HybridClock("phone", () => 1_000_000, { maxDrift: 60_000 });
    const peer = new Peer("phone", clock, () => {}, { frontier: saved });
    expect(clock.current().wall).toBe(yearAhead);
    expect(() => peer.add("milk")).not.toThrow();
  });

  it("leaves the clock alone when there is nothing to move it past", () => {
    const fresh = peerAt(5_000);
    const restarted = peerAt(5_000, { frontier: emptyFrontier(), state: emptyChecklist() });
    expect(restarted.clock.current()).toEqual(fresh.clock.current());
  });
});

describe("why a device keeps its frontier: a restart after data was thrown away", () => {
  /**
   * A device with a milk item, and an eggs item and a tea item that it removed. Later its checklist
   * is cut down, by hand here, to hold only milk: the other items and their removal markers are
   * gone, and with them the newest stamps the device made. This is what clearing old removals will
   * do. The device's stamps, by counter: milk 0 to 3, eggs 4 to 7, an edit of the eggs 8, tea 9 to 12.
   */
  function history() {
    const before = peerAt(10_000);
    const milk = before.add("milk");
    const eggs = before.add("eggs");
    before.setText(eggs, "free range eggs");
    const tea = before.add("tea");
    before.remove(eggs);
    before.remove(tea);
    const kept = (id: string) => id === milk;
    const cleared: ChecklistState = {
      items: {
        adds: new Map([...before.state.items.adds].filter(([, id]) => kept(id))),
        removed: new Set(),
      },
      fields: new Map([...before.state.fields].filter(([id]) => kept(id))),
    };
    return { before, milk, cleared };
  }

  /** The tags of the adds in `state` that `cleared` did not have: what a device made after it started. */
  function madeAfter(state: ChecklistState, cleared: ChecklistState): string[] {
    return [...state.items.adds.keys()].filter((tag) => !cleared.items.adds.has(tag));
  }

  it("shows the checklist has lost the stamps the frontier still holds", () => {
    const { before, cleared } = history();
    expect(frontierOf(cleared).get("phone")).toEqual(stamp("phone", 10_000, 3));
    expect(before.frontier.get("phone")).toEqual(stamp("phone", 10_000, 12));
  });

  it("reuses a tag when it starts from the checklist alone, and the new item is taken for the removed one", () => {
    const { before, cleared } = history();
    const restarted = peerAt(10_000, { state: cleared });
    restarted.add("bread");
    restarted.add("rice"); // the clock is back at a stamp the device passed long ago, so sooner or later this happens
    const reused = madeAfter(restarted.state, cleared).filter((tag) => before.state.items.removed.has(tag));
    expect(reused).toEqual(["10000:12:phone"]); // the tag of the tea that was removed
    // On a device that kept the old removal, the new item is gone as soon as the two merge.
    const stale = peerAt(10_000, { state: before.state });
    const merged = mergeChecklists(stale.state, restarted.state);
    expect(listItems(merged).map((item) => item.text)).toEqual(["milk", "bread"]);
  });

  it("then lets devices disagree, because one tag now names two items", () => {
    const { before, cleared } = history();
    const restarted = peerAt(10_000, { state: cleared });
    restarted.add("bread");
    restarted.add("rice");
    const stale = peerAt(10_000, { state: before.state });
    const oneWay = canonicalForm(mergeChecklists(stale.state, restarted.state));
    const otherWay = canonicalForm(mergeChecklists(restarted.state, stale.state));
    expect(oneWay).not.toBe(otherWay);
  });

  it("makes new tags when it starts from the frontier as well, and devices agree", () => {
    const { before, cleared } = history();
    const restarted = peerAt(10_000, { state: cleared, frontier: before.frontier });
    restarted.add("bread");
    restarted.add("rice");
    for (const tag of madeAfter(restarted.state, cleared)) expect(before.state.items.adds.has(tag)).toBe(false);
    const stale = peerAt(10_000, { state: before.state });
    expect(canonicalForm(mergeChecklists(stale.state, restarted.state))).toBe(
      canonicalForm(mergeChecklists(restarted.state, stale.state)),
    );
    expect(listItems(mergeChecklists(stale.state, restarted.state)).map((item) => item.text)).toEqual([
      "milk",
      "bread",
      "rice",
    ]);
    // Everything the device makes from now on is newer than anything it held.
    expect(compareHlc(frontierOf(restarted.state).get("phone") as Hlc, before.frontier.get("phone") as Hlc)).toBeGreaterThan(0);
  });

  it("does not need the frontier while the checklist still holds the device's newest stamp", () => {
    const { before } = history();
    // Only the removal markers are lost: the adds still hold the newest stamps the device made.
    const withoutMarkers: ChecklistState = {
      items: { adds: before.state.items.adds, removed: new Set() },
      fields: before.state.fields,
    };
    const restarted = peerAt(10_000, { state: removeItem(withoutMarkers, "no such item") });
    restarted.add("bread");
    restarted.add("rice");
    for (const tag of madeAfter(restarted.state, withoutMarkers)) expect(before.state.items.adds.has(tag)).toBe(false);
  });
});
