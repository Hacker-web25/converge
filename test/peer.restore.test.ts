import { describe, expect, it } from "vitest";
import { latestStamp, mergeChecklists, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { decodeChecklist, encodeChecklist } from "../src/codec";
import { canonicalForm, digestOf } from "../src/digest";
import { compareHlc } from "../src/hlc";
import { loadChecklist, saveChecklist } from "../src/persist";
import { Peer } from "../src/peer";
import { MemoryStore } from "../src/store";

function peerAt(wall: number, state?: ChecklistState, id = "phone"): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, state ? { state } : {});
}

/** What a device saved to disk: its checklist after adding milk and eggs, with the wall clock at 10 000. */
function saved(): { state: ChecklistState; milk: string; eggs: string } {
  const before = peerAt(10_000);
  const milk = before.add("milk");
  const eggs = before.add("eggs");
  return { state: before.state, milk, eggs };
}

describe("a Peer that starts from a saved checklist", () => {
  it("shows the saved items", () => {
    const { state, milk, eggs } = saved();
    const peer = peerAt(10_000, state);
    expect(peer.items()).toEqual([
      { id: milk, text: "milk", done: false },
      { id: eggs, text: "eggs", done: false },
    ]);
  });

  it("starts empty when there is no saved state", () => {
    expect(peerAt(10_000).items()).toEqual([]);
  });

  it("holds exactly the checklist it was given, so its digest is that checklist's digest", () => {
    const { state } = saved();
    const peer = peerAt(10_000, state);
    expect(peer.state).toBe(state);
    expect(peer.digest()).toBe(digestOf(state));
  });

  it("moves the clock past the saved stamps even when its wall clock is far behind", () => {
    const { state } = saved();
    const peer = peerAt(1_000, state); // the device's clock was reset to long before the save
    const newest = latestStamp(state);
    expect(newest).toBeDefined();
    expect(compareHlc(peer.clock.current(), newest!)).toBeGreaterThan(0);
    const id = peer.add("bread");
    expect(compareHlc(peer.clock.current(), newest!)).toBeGreaterThan(0);
    expect(peer.items().map((item) => item.id)).toContain(id);
  });

  it("lets an edit made after the restart beat the text it restored, whatever the wall clock says", () => {
    const { state, milk } = saved();
    const peer = peerAt(1_000, state);
    peer.setText(milk, "oat milk");
    // Merging with the pre-restart state (as a stale device might send it) must not undo the edit.
    expect(mergeChecklists(peer.state, state).fields.get(milk)?.text.value).toBe("oat milk");
    expect(mergeChecklists(state, peer.state).fields.get(milk)?.text.value).toBe("oat milk");
  });

  it("does not touch the clock when there is nothing saved to move it past", () => {
    const fresh = peerAt(5_000);
    const restoredEmpty = peerAt(5_000, peerAt(1).state);
    expect(restoredEmpty.clock.current()).toEqual(fresh.clock.current());
  });

  it("never reuses an item id it had already made", () => {
    const { state, milk, eggs } = saved();
    // Same wall time as before, which is the worst case: the new clock starts
    // exactly where the old one did.
    const peer = peerAt(10_000, state);
    const bread = peer.add("bread");
    expect([milk, eggs]).not.toContain(bread);
    expect(peer.items().map((item) => item.text)).toEqual(["milk", "eggs", "bread"]);
  });

  it("comes back from storage and keeps working", () => {
    const stores = [new MemoryStore(), new MemoryStore()];
    const before = peerAt(10_000);
    const milk = before.add("milk");
    before.setDone(milk, true);
    saveChecklist(stores, before.state);

    const loaded = loadChecklist(stores);
    expect(loaded.outcome).toBe("ok");
    const after = peerAt(2_000, loaded.state); // restarted with a clock that is behind
    expect(after.items()).toEqual([{ id: milk, text: "milk", done: true }]);
    after.setDone(milk, false);
    expect(after.items()).toEqual([{ id: milk, text: "milk", done: false }]);
  });
});

describe("why the clock has to be moved: a restart without it", () => {
  /** What a careless restart does: build a fresh Peer and put the loaded checklist in by hand. */
  function careless(wall: number, state: ChecklistState): Peer {
    const peer = peerAt(wall);
    peer.state = state;
    return peer;
  }

  it("reuses an item id, so a new item overwrites an old one with the very same stamps", () => {
    const { state, milk } = saved();
    const peer = careless(10_000, state);
    const reused = peer.add("bread");
    expect(reused).toBe(milk); // the id of the milk item, made again
    expect(peer.state.fields.get(milk)?.text).toEqual({
      value: "bread",
      stamp: state.fields.get(milk)?.text.stamp, // identical stamp, different value
    });
  });

  it("then lets devices disagree, because equal stamps cannot say which value wins", () => {
    const { state } = saved();
    const stale = peerAt(10_000, state); // another device, still holding the milk item
    const restarted = careless(10_000, state);
    restarted.add("bread"); // silently becomes a second write to the milk item
    const oneWay = canonicalForm(mergeChecklists(stale.state, restarted.state));
    const otherWay = canonicalForm(mergeChecklists(restarted.state, stale.state));
    expect(oneWay).not.toBe(otherWay); // merge is no longer commutative: replicas would diverge
  });

  it("does none of that when the clock is moved past the saved stamps", () => {
    const { state } = saved();
    const stale = peerAt(10_000, state);
    const restarted = peerAt(10_000, state);
    restarted.add("bread");
    expect(canonicalForm(mergeChecklists(stale.state, restarted.state))).toBe(
      canonicalForm(mergeChecklists(restarted.state, stale.state)),
    );
  });
});

describe("what comes back from a file", () => {
  it("is a state the clock can be moved past, like any other", () => {
    const { state } = saved();
    const result = decodeChecklist(encodeChecklist(state));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const peer = peerAt(1, result.state);
    expect(compareHlc(peer.clock.current(), latestStamp(state)!)).toBeGreaterThan(0);
  });
});
