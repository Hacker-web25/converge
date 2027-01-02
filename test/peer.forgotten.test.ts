import { describe, expect, it } from "vitest";
import type { ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { forgottenList } from "../src/forgotten";
import { Peer, type SyncMessage } from "../src/peer";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, options);
}

const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

/**
 * The phone adds milk and the laptop and a stale third device get it. The laptop removes it, the phone is shown
 * that the laptop holds the removal and forgets it. The laptop has not forgotten it, and the stale device has never
 * heard of it, so it still holds milk alive.
 */
function phoneForgot(options: ConstructorParameters<typeof Peer>[3] = {}) {
  const phone = peerAt("phone", 1_000, options);
  const laptop = peerAt("laptop", 1_000);
  const stale = peerAt("stale", 1_000);
  const milk = phone.add("milk");
  laptop.receive("phone", state(phone.state));
  stale.receive("phone", state(phone.state));
  laptop.remove(milk);
  const tag = [...laptop.state.items.removed][0] as string;
  phone.receive("laptop", state(laptop.state));
  expect(phone.clear(["laptop"])).toBe(1);
  return { phone, laptop, stale, milk, tag };
}

describe("Peer.forgotten", () => {
  it("is nothing for a device that has forgotten nothing", () => {
    expect(peerAt("phone", 1_000).forgotten().size).toBe(0);
  });

  it("holds the tags of what the device forgot, and nothing else", () => {
    const { phone, tag } = phoneForgot();
    expect([...phone.forgotten()]).toEqual([tag]);
  });

  it("is the same set until the device forgets more, so what is saved after each change is not worked out again", () => {
    const { phone, laptop, stale } = phoneForgot();
    const before = phone.forgotten();
    phone.add("eggs");
    phone.receive("laptop", state(laptop.state));
    phone.receive("stale", state(stale.state));
    expect(phone.forgotten()).toBe(before);
  });

  it("grows by the removals the device forgets next, in the order they are kept in", () => {
    let now = 1_000;
    const phone = new Peer("phone", new HybridClock("phone", () => now), () => {});
    const laptop = new Peer("laptop", new HybridClock("laptop", () => now), () => {});
    const milk = phone.add("milk");
    now = 2_000;
    const eggs = phone.add("eggs");
    laptop.receive("phone", state(phone.state));
    laptop.remove(eggs);
    phone.receive("laptop", state(laptop.state));
    phone.clear(["laptop"]);
    laptop.remove(milk);
    phone.receive("laptop", state(laptop.state));
    phone.clear(["laptop"]);
    const list = forgottenList(phone.forgotten());
    expect(list).toHaveLength(2);
    expect(list[0]?.startsWith("1000:")).toBe(true);
    expect(list[1]?.startsWith("2000:")).toBe(true);
  });
});

describe("a Peer that is started from the tags it forgot", () => {
  it("turns away an add that comes alone from a device that never heard of the removal, as it did before it stopped", () => {
    const { phone, stale, tag } = phoneForgot();
    const again = peerAt("phone", 5_000, { state: phone.state, frontier: phone.frontier, forgotten: phone.forgotten() });
    again.receive("stale", state(stale.state));
    expect(again.items()).toEqual([]);
    expect(again.state.items.adds.has(tag)).toBe(false);
  });

  it("does not take the removal back from a device that still holds it", () => {
    const { phone, laptop, tag } = phoneForgot();
    const again = peerAt("phone", 5_000, { state: phone.state, frontier: phone.frontier, forgotten: phone.forgotten() });
    again.receive("laptop", state(laptop.state));
    expect(again.state.items.removed.has(tag)).toBe(false);
    expect(again.state.items.adds.has(tag)).toBe(false);
  });

  it("tells the device that sent the removal that it was held, as it did before it stopped", () => {
    const { phone, laptop, tag } = phoneForgot();
    const sent: { to: string; message: SyncMessage }[] = [];
    const again = new Peer("phone", new HybridClock("phone", () => 5_000), (to, message) => void sent.push({ to, message }), {
      state: phone.state,
      frontier: phone.frontier,
      forgotten: phone.forgotten(),
    });
    again.receive("laptop", state(laptop.state));
    expect(sent).toEqual([{ to: "laptop", message: { kind: "cleared", tags: [tag] } }]);
  });

  it("is the limit that a device that is not given them has forgotten that it forgot, and the item comes back", () => {
    const { phone, stale, tag } = phoneForgot();
    const careless = peerAt("phone", 5_000, { state: phone.state, frontier: phone.frontier });
    expect(careless.forgotten().size).toBe(0);
    careless.receive("stale", state(stale.state));
    expect(careless.items().map((item) => item.text)).toEqual(["milk"]);
    expect(careless.state.items.adds.has(tag)).toBe(true);
  });

  it("hands back the tags it was given, as the set it remembers", () => {
    const { phone, tag } = phoneForgot();
    const again = peerAt("phone", 5_000, { state: phone.state, frontier: phone.frontier, forgotten: phone.forgotten() });
    expect([...again.forgotten()]).toEqual([tag]);
  });

  it("keeps the newest maxCleared of them, by stamp, when it was given more", () => {
    const tags = [1, 2, 3, 4, 5].map((wall) => `${wall}:0:phone`);
    const again = peerAt("phone", 5_000, { forgotten: new Set([tags[3], tags[0], tags[4], tags[1], tags[2]] as string[]), maxCleared: 2 });
    expect(forgottenList(again.forgotten())).toEqual([tags[3], tags[4]]);
  });

  it("keeps none of them when it may remember none", () => {
    const again = peerAt("phone", 5_000, { forgotten: new Set(["1:0:phone"]), maxCleared: 0 });
    expect(again.forgotten().size).toBe(0);
  });

  it("refuses a tag that is not written as this program writes tags", () => {
    for (const bad of ["", "phone", "01:0:phone", "1:0"]) {
      expect(() => peerAt("phone", 5_000, { forgotten: new Set([bad]) }), bad).toThrow(RangeError);
    }
  });
});

describe("the memory when a Peer forgets", () => {
  it("holds the forgotten tags already when the smaller list is handed to onChange, so one save can hold both", () => {
    const seen: { removed: number; adds: number; forgotten: string[] }[] = [];
    let phone: Peer | undefined;
    const made = peerAt("phone", 1_000, {
      onChange: (checklist) =>
        void seen.push({ removed: checklist.items.removed.size, adds: checklist.items.adds.size, forgotten: [...(phone as Peer).forgotten()] }),
    });
    phone = made;
    const laptop = peerAt("laptop", 1_000);
    const milk = made.add("milk");
    laptop.receive("phone", state(made.state));
    laptop.remove(milk);
    made.receive("laptop", state(laptop.state));
    seen.length = 0;
    expect(made.clear(["laptop"])).toBe(1);
    const tag = [...laptop.state.items.removed][0] as string;
    // The hook ran once, with the list that no longer has the removal or the add, and the tag already remembered.
    expect(seen).toEqual([{ removed: 0, adds: 0, forgotten: [tag] }]);
  });

  it("is as it was when onChange throws, and a later clear forgets the same tags", () => {
    let failing = true;
    let phone: Peer | undefined;
    const sawDuringFailure: string[][] = [];
    const made = peerAt("phone", 1_000, {
      onChange: () => {
        if (failing) {
          sawDuringFailure.push([...(phone as Peer).forgotten()]);
          throw new Error("disk full");
        }
      },
    });
    phone = made;
    failing = false;
    const laptop = peerAt("laptop", 1_000);
    const milk = made.add("milk");
    laptop.receive("phone", state(made.state));
    laptop.remove(milk);
    made.receive("laptop", state(laptop.state));
    failing = true;
    const before = made.forgotten();
    expect(() => made.clear(["laptop"])).toThrow("disk full");
    // While the hook was running the tag was remembered, and once it threw it was not.
    expect(sawDuringFailure).toHaveLength(1);
    expect(sawDuringFailure[0]).toHaveLength(1);
    expect(made.forgotten()).toBe(before);
    expect(made.state.items.removed.size).toBe(1);
    failing = false;
    expect(made.clear(["laptop"])).toBe(1);
    expect(made.forgotten().size).toBe(1);
  });

  it("does not change the memory when it takes in a list, so what is saved for it is the memory it had", () => {
    const seen: number[] = [];
    let phone: Peer | undefined;
    const { phone: forgot, laptop } = phoneForgot();
    phone = peerAt("phone", 5_000, {
      state: forgot.state,
      frontier: forgot.frontier,
      forgotten: forgot.forgotten(),
      onChange: () => void seen.push((phone as Peer).forgotten().size),
    });
    const eggs = laptop.add("eggs");
    expect(eggs).toBeTruthy();
    phone.receive("laptop", state(laptop.state));
    expect(seen).toEqual([1]);
  });
});
