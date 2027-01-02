import { describe, expect, it } from "vitest";
import type { ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { Peer, type SyncMessage } from "../src/peer";

/** A device whose clock reads `wall()`, so that what it adds later is stamped later. */
function peerWith(id: string, wall: () => number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, wall), () => {}, options);
}

const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

describe("which tags a Peer keeps when it forgets more than it may remember", () => {
  /**
   * The phone adds milk at time 1,000 and eggs at time 2,000, and the laptop removes them, the newer one first.
   * The phone forgets each removal as soon as the laptop shows it holds it, so it forgets eggs, whose stamp is
   * newer, in one call and milk, whose stamp is older, in a later one.
   */
  function forgetEggsThenMilk(maxCleared: number) {
    let now = 1_000;
    const phone = peerWith("phone", () => now, { maxCleared });
    const laptop = peerWith("laptop", () => now);
    const milk = phone.add("milk");
    now = 2_000;
    const eggs = phone.add("eggs");
    laptop.receive("phone", state(phone.state));
    laptop.remove(eggs);
    const eggsTag = [...laptop.state.items.removed][0] as string;
    phone.receive("laptop", state(laptop.state));
    expect(phone.clear(["laptop"])).toBe(1);
    laptop.remove(milk);
    phone.receive("laptop", state(laptop.state));
    expect(phone.clear(["laptop"])).toBe(1);
    const milkTag = [...laptop.state.items.removed].find((tag) => tag !== eggsTag) as string;
    return { phone, laptop, milkTag, eggsTag };
  }

  it("keeps the tag with the newest stamp, though it was forgotten first", () => {
    const { phone, laptop, milkTag, eggsTag } = forgetEggsThenMilk(1);
    phone.receive("laptop", state(laptop.state));
    // The laptop still holds both removals and sends both. The phone turns away the one it kept, and takes the one it let go of.
    expect(phone.state.items.removed.has(eggsTag)).toBe(false);
    expect(phone.state.items.removed.has(milkTag)).toBe(true);
  });

  it("keeps both when it may remember both", () => {
    const { phone, laptop } = forgetEggsThenMilk(2);
    phone.receive("laptop", state(laptop.state));
    expect(phone.state.items.removed.size).toBe(0);
  });
});
