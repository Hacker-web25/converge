import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { frontierOf, dominates } from "../src/frontier";
import { Peer, type SyncMessage } from "../src/peer";
import type { ChecklistState } from "../src/checklist";
import type { Frontier } from "../src/frontier";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, options);
}

const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

/**
 * The phone adds milk and eggs and removes the milk. The laptop and the tablet both hold the removal,
 * and the phone has been told so by each of them.
 */
function threeDevices() {
  const phone = peerAt("phone", 1_000);
  const milk = phone.add("milk");
  const eggs = phone.add("eggs");
  phone.remove(milk);
  const tag = [...phone.state.items.removed][0] as string;
  const laptop = peerAt("laptop", 1_000);
  const tablet = peerAt("tablet", 1_000);
  laptop.receive("phone", state(phone.state));
  tablet.receive("phone", state(phone.state));
  return { phone, laptop, tablet, milk, eggs, tag };
}

describe("Peer.clearable", () => {
  it("lists nothing while a device on the roster has not shown that it holds the removal", () => {
    const { phone } = threeDevices();
    expect(phone.clearable(["laptop"])).toEqual([]);
    expect(phone.clearable(["laptop", "tablet"])).toEqual([]);
  });

  it("lists the removal once every device on the roster has", () => {
    const { phone, laptop, tablet, tag } = threeDevices();
    phone.receive("laptop", state(laptop.state));
    expect(phone.clearable(["laptop"])).toEqual([tag]);
    expect(phone.clearable(["laptop", "tablet"])).toEqual([]);
    phone.receive("tablet", state(tablet.state));
    expect(phone.clearable(["laptop", "tablet"])).toEqual([tag]);
  });

  it("is not asked about the device itself, and counts a name given twice once", () => {
    const { phone, laptop, tag } = threeDevices();
    phone.receive("laptop", state(laptop.state));
    expect(phone.clearable(["phone", "laptop", "laptop", "phone"])).toEqual([tag]);
  });

  it("lists every removal when nobody else is on the roster", () => {
    const { phone, tag } = threeDevices();
    expect(phone.clearable([])).toEqual([tag]);
  });

  it("does not list a removal a device on the roster holds only because it is listed", () => {
    const { phone, tag } = threeDevices();
    // A device that is on the roster and has never been heard from holds nothing, as far as is known.
    expect(phone.clearable(["ghost"])).toEqual([]);
    expect(phone.holdersOfRemoval(tag)).toEqual([]);
  });

  it("lists each removal on its own: one that every device holds and one that not every device does", () => {
    const { phone, laptop, tablet, eggs, tag } = threeDevices();
    phone.remove(eggs);
    const second = [...phone.state.items.removed].find((other) => other !== tag) as string;
    laptop.receive("phone", state(phone.state));
    phone.receive("laptop", state(laptop.state));
    phone.receive("tablet", state(tablet.state));
    // The tablet has not been given the second removal.
    expect(phone.clearable(["laptop", "tablet"])).toEqual([tag]);
    expect(phone.clearable(["laptop"]).sort()).toEqual([tag, second].sort());
  });

  it("lists the tags in order, whatever order the devices were heard in", () => {
    const phone = peerAt("phone", 1_000);
    for (let i = 0; i < 5; i++) phone.remove(phone.add(`item ${i}`));
    const listed = phone.clearable([]);
    expect(listed).toHaveLength(5);
    expect(listed).toEqual([...listed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
  });
});

describe("Peer.clear", () => {
  it("forgets the removals that are ready, and says how many", () => {
    const { phone, laptop, tag } = threeDevices();
    phone.receive("laptop", state(laptop.state));
    expect(phone.clear(["laptop"])).toBe(1);
    expect(phone.state.items.removed.size).toBe(0);
    expect(phone.state.items.adds.has(tag)).toBe(false);
  });

  it("does nothing when no removal is ready, and does not call onChange", () => {
    let saves = 0;
    const phone = peerAt("phone", 1_000, { onChange: () => void saves++ });
    phone.remove(phone.add("milk"));
    saves = 0;
    expect(phone.clear(["laptop"])).toBe(0);
    expect(saves).toBe(0);
    expect(phone.state.items.removed.size).toBe(1);
  });

  it("leaves the list as it was, and the removed item can still be restored with its text and tick", () => {
    const { phone, laptop, milk } = threeDevices();
    phone.setText(milk, "oat milk");
    phone.setDone(milk, true);
    laptop.receive("phone", state(phone.state));
    phone.receive("laptop", state(laptop.state));
    const before = phone.items();
    phone.clear(["laptop"]);
    expect(phone.items()).toEqual(before);
    phone.restore(milk);
    expect(phone.items().find((item) => item.id === milk)).toEqual({ id: milk, text: "oat milk", done: true });
  });

  it("hands the smaller checklist, and a frontier that is not behind it, to onChange", () => {
    const seen: { state: ChecklistState; frontier: Frontier }[] = [];
    const phone = peerAt("phone", 1_000, { onChange: (next, frontier) => void seen.push({ state: next, frontier }) });
    phone.remove(phone.add("milk"));
    const before = phone.frontier;
    phone.clear([]);
    const last = seen[seen.length - 1];
    expect(last?.state).toBe(phone.state);
    expect(last?.state.items.removed.size).toBe(0);
    expect(dominates(last?.frontier ?? new Map(), frontierOf(phone.state))).toBe(true);
    expect(phone.frontier).toBe(last?.frontier);
    // The stamp of the add that went is still held, though the list no longer shows it.
    expect(dominates(phone.frontier, before)).toBe(true);
    expect(frontierOf(phone.state).get("phone")?.counter).toBeLessThan(before.get("phone")?.counter ?? 0);
  });

  it("forgets what it knew of who holds a removal it has forgotten, and keeps the rest", () => {
    const { phone, laptop, tablet, eggs, tag } = threeDevices();
    phone.remove(eggs);
    const second = [...phone.state.items.removed].find((other) => other !== tag) as string;
    laptop.receive("phone", state(phone.state));
    phone.receive("laptop", state(laptop.state));
    phone.receive("tablet", state(tablet.state));
    phone.clear(["laptop", "tablet"]);
    expect(phone.holdersOfRemoval(tag)).toEqual([]);
    expect(phone.holdersOfRemoval(second)).toEqual(["laptop"]);
  });

  it("does nothing the second time", () => {
    const { phone, laptop } = threeDevices();
    phone.receive("laptop", state(laptop.state));
    expect(phone.clear(["laptop"])).toBe(1);
    expect(phone.clear(["laptop"])).toBe(0);
  });

  it("keeps the removals if onChange throws, and can do it again", () => {
    let failing = true;
    const phone = peerAt("phone", 1_000, {
      onChange: () => {
        if (failing) throw new Error("disk full");
      },
    });
    failing = false;
    const milk = phone.add("milk");
    phone.remove(milk);
    const laptop = peerAt("laptop", 1_000);
    laptop.receive("phone", state(phone.state));
    phone.receive("laptop", state(laptop.state));
    failing = true;
    expect(() => phone.clear(["laptop"])).toThrow("disk full");
    expect(phone.state.items.removed.size).toBe(1);
    expect(phone.clearable(["laptop"])).toHaveLength(1);
    failing = false;
    expect(phone.clear(["laptop"])).toBe(1);
  });

  it("does not change what the next greeting says by more than the removal it forgot", () => {
    const { phone, laptop } = threeDevices();
    phone.receive("laptop", state(laptop.state));
    const before = phone.digest();
    phone.clear(["laptop"]);
    expect(phone.digest()).not.toBe(before);
    const again = peerAt("phone", 1_000, { state: phone.state, frontier: phone.frontier });
    expect(again.digest()).toBe(phone.digest());
  });
});

describe("a device that has forgotten a removal and starts again", () => {
  /** A device that added an item, removed it, brought it back, removed it again and forgot both removals, and what it saved. */
  function forgot() {
    let saved: { state: ChecklistState; frontier: Frontier } | undefined;
    const phone = peerAt("phone", 1_000, { onChange: (next, frontier) => void (saved = { state: next, frontier }) });
    const milk = phone.add("milk");
    phone.remove(milk);
    phone.restore(milk);
    phone.remove(milk);
    const tags = [...phone.state.items.removed];
    phone.clear([]);
    return { milk, tags, saved: saved as { state: ChecklistState; frontier: Frontier } };
  }

  it("does not give a new add the tag of one it forgot, when it starts from its frontier", () => {
    const { milk, tags, saved } = forgot();
    expect(tags).toHaveLength(2);
    const again = peerAt("phone", 1_000, { state: saved.state, frontier: saved.frontier });
    again.restore(milk);
    const made = [...again.state.items.adds.keys()];
    expect(made).toHaveLength(1);
    for (const tag of tags) expect(made).not.toContain(tag);
  });

  it("would give it the tag of one it forgot if it started from the checklist alone, which is why the frontier is saved", () => {
    const { milk, tags, saved } = forgot();
    const again = peerAt("phone", 1_000, { state: saved.state });
    again.restore(milk);
    expect(tags).toContain([...again.state.items.adds.keys()][0]);
  });
});
