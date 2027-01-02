import { describe, expect, it } from "vitest";
import { itemsInBuckets } from "../src/buckets";
import type { ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { MAX_CLEARED, Peer, type SyncMessage } from "../src/peer";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, options);
}

const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

/**
 * The phone adds milk and the laptop and a third device get it. The laptop removes it and the phone is
 * told, and the laptop shows the phone that it holds the removal. Then the phone forgets the removal.
 * The laptop has not, and the third device has never heard of it, so it still holds milk.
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

describe("a Peer that has forgotten a removal", () => {
  it("does not take it back when a device that still holds it sends it", () => {
    const { phone, laptop, tag } = phoneForgot();
    const before = phone.state;
    phone.receive("laptop", state(laptop.state));
    expect(phone.state).toBe(before);
    expect(phone.state.items.removed.has(tag)).toBe(false);
    expect(phone.state.items.adds.has(tag)).toBe(false);
  });

  it("does not save, or tell its listeners, when all it was sent was what it forgot", () => {
    let saves = 0;
    const { phone, laptop } = phoneForgot({ onChange: () => void saves++ });
    saves = 0;
    phone.receive("laptop", state(laptop.state));
    expect(saves).toBe(0);
  });

  it("does not take back an add it forgot that arrives without its removal, which would put the item back on the list", () => {
    const { phone, stale, tag } = phoneForgot();
    expect(stale.items().map((item) => item.text)).toEqual(["milk"]);
    phone.receive("stale", state(stale.state));
    expect(phone.items()).toEqual([]);
    expect(phone.state.items.adds.has(tag)).toBe(false);
  });

  it("leaves out what it forgot from a state that holds many more adds than it forgot", () => {
    const { phone, laptop, stale, tag } = phoneForgot();
    for (const text of ["eggs", "bread", "rice"]) laptop.add(text);
    for (const text of ["tea", "salt"]) stale.add(text);
    expect(laptop.state.items.adds.size).toBeGreaterThan(3);

    // With the removal, as a device that still holds it sends it
    phone.receive("laptop", state(laptop.state));
    expect(phone.state.items.adds.has(tag)).toBe(false);
    expect(phone.state.items.removed.size).toBe(0);
    expect(phone.items().map((item) => item.text).sort()).toEqual(["bread", "eggs", "rice"]);

    // and without it, as a device sends it that never heard of it, with milk still on its list
    phone.receive("stale", state(stale.state));
    expect(phone.state.items.adds.has(tag)).toBe(false);
    expect(phone.items().map((item) => item.text).sort()).toEqual(["bread", "eggs", "rice", "salt", "tea"]);
  });

  it("takes in the item's registers from a state that has them, though it leaves the removal out", () => {
    const { phone, laptop, milk } = phoneForgot();
    laptop.setText(milk, "oat milk");
    phone.receive("laptop", state(laptop.state));
    expect(phone.state.items.removed.size).toBe(0);
    expect(phone.state.fields.get(milk)?.text.value).toBe("oat milk");
  });

  it("takes in a new add of the same item, such as a restore on another device", () => {
    const { phone, laptop, milk } = phoneForgot();
    laptop.restore(milk);
    phone.receive("laptop", state(laptop.state));
    expect(phone.items().map((item) => item.id)).toEqual([milk]);
    // and the removal it forgot stays forgotten
    expect(phone.state.items.removed.size).toBe(0);
  });

  it("leaves out what it forgot from a slice in the same way", () => {
    const { phone, laptop, tag } = phoneForgot();
    const all = [0, 1, 2, 3, 4, 5, 6, 7];
    phone.receive("laptop", { kind: "slice", count: 8, buckets: all, state: itemsInBuckets(laptop.state, 8, all) });
    expect(phone.state.items.adds.has(tag)).toBe(false);
  });

  it("takes in a removal it has not forgotten, as it always did", () => {
    const { phone, laptop, milk } = phoneForgot();
    const eggs = laptop.add("eggs");
    laptop.remove(eggs);
    void milk;
    phone.receive("laptop", state(laptop.state));
    expect(phone.state.items.removed.size).toBe(1);
  });

  it("answers a state it took in part of as if the sender had sent only that part", () => {
    const sent: { to: string; message: SyncMessage }[] = [];
    const phone = new Peer("phone", new HybridClock("phone", () => 1_000), (to, message) => sent.push({ to, message }));
    const laptop = peerAt("laptop", 1_000);
    const milk = phone.add("milk");
    laptop.receive("phone", state(phone.state));
    laptop.remove(milk);
    phone.receive("laptop", state(laptop.state));
    phone.clear(["laptop"]);
    sent.length = 0;
    phone.receive("laptop", { kind: "state", state: laptop.state, reply: true });
    // The laptop holds the item exactly as the phone does, apart from what the phone forgot: no state to send
    // back, only the notice that the phone forgot that removal.
    expect(sent).toEqual([{ to: "laptop", message: { kind: "cleared", tags: [...laptop.state.items.removed] } }]);
  });

  it("is a bound that is kept: the oldest tag it forgot is the first to be taken back", () => {
    const phone = peerAt("phone", 1_000, { maxCleared: 1 });
    const laptop = peerAt("laptop", 1_000);
    const first = phone.add("milk");
    const second = phone.add("eggs");
    phone.remove(first);
    phone.remove(second);
    const tags = [...phone.state.items.removed];
    laptop.receive("phone", state(phone.state));
    phone.receive("laptop", state(laptop.state));
    expect(phone.clear(["laptop"])).toBe(2);
    phone.receive("laptop", state(laptop.state));
    const taken = [...phone.state.items.removed];
    expect(taken).toHaveLength(1);
    // The one that was made first has been let go of, and is taken back.
    expect(tags.indexOf(taken[0] as string)).toBe(0);
  });

  it("forgets nothing at all when it is not allowed to remember any", () => {
    const { phone, laptop, tag } = phoneForgot({ maxCleared: 0 });
    phone.receive("laptop", state(laptop.state));
    expect(phone.state.items.removed.has(tag)).toBe(true);
  });

  it("is not remembered when the device starts again without the tags it forgot, so a device that saves has to save them (see `forgotten`)", () => {
    const { phone, laptop, tag } = phoneForgot();
    const again = peerAt("phone", 5_000, { state: phone.state, frontier: phone.frontier });
    again.receive("laptop", state(laptop.state));
    expect(again.state.items.removed.has(tag)).toBe(true);
  });

  it("does not remember what it was not able to forget", () => {
    let failing = false;
    const phone = peerAt("phone", 1_000, {
      onChange: () => {
        if (failing) throw new Error("disk full");
      },
    });
    const laptop = peerAt("laptop", 1_000);
    const milk = phone.add("milk");
    laptop.receive("phone", state(phone.state));
    laptop.remove(milk);
    phone.receive("laptop", state(laptop.state));
    failing = true;
    expect(() => phone.clear(["laptop"])).toThrow("disk full");
    failing = false;
    phone.receive("laptop", state(laptop.state));
    expect(phone.state.items.removed.size).toBe(1);
  });
});

describe("the limit on what a Peer remembers having forgotten", () => {
  it("is 10,000 unless it is changed", () => {
    expect(MAX_CLEARED).toBe(10_000);
  });

  it.each([-1, 1.5, Number.NaN, Infinity])("refuses %s", (value) => {
    expect(() => peerAt("phone", 1_000, { maxCleared: value })).toThrow(RangeError);
  });

  it("allows 0", () => {
    expect(() => peerAt("phone", 1_000, { maxCleared: 0 })).not.toThrow();
  });
});
