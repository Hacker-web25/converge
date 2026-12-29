import { describe, expect, it } from "vitest";
import type { ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { Peer, type SyncMessage } from "../src/peer";

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

function device(id: string, options: ConstructorParameters<typeof Peer>[3] = {}) {
  const sent: Sent[] = [];
  const peer = new Peer(id, new HybridClock(id, () => 1_000), (to, message) => sent.push({ to, message }), options);
  return { peer, sent };
}

type Device = ReturnType<typeof device>;

const state = (checklist: ChecklistState): SyncMessage => ({ kind: "state", state: checklist, reply: false });

/** Deliver everything the devices have sent each other, replies included, until nothing is left. */
function pump(devices: Readonly<Record<string, Device>>): void {
  for (let round = 0; round < 50; round++) {
    let moved = false;
    for (const [from, source] of Object.entries(devices)) {
      for (const mail of source.sent.splice(0)) {
        moved = true;
        devices[mail.to]?.peer.receive(from, mail.message);
      }
    }
    if (!moved) return;
  }
  throw new Error("the devices never stopped sending");
}

/**
 * The phone adds `count` items and the laptop and a third device get them. The laptop removes them all
 * and shows the phone so, and the phone then forgets the removals. The laptop still holds them, and the
 * third device never heard of the removals, so it still holds the items.
 */
function phoneForgot(count = 1, options: ConstructorParameters<typeof Peer>[3] = {}) {
  const phone = device("phone", options);
  const laptop = device("laptop");
  const stale = device("stale");
  const ids = Array.from({ length: count }, (_, i) => phone.peer.add(`item ${i}`));
  laptop.peer.receive("phone", state(phone.peer.state));
  stale.peer.receive("phone", state(phone.peer.state));
  for (const id of ids) laptop.peer.remove(id);
  phone.peer.receive("laptop", state(laptop.peer.state));
  expect(phone.peer.clear(["laptop"])).toBe(count);
  phone.sent.length = 0;
  return { phone, laptop, stale, ids };
}

describe("a Peer that is sent a removal it has forgotten", () => {
  it("tells the sender that it held the removal, naming it", () => {
    const { phone, laptop } = phoneForgot();
    const tag = [...laptop.peer.state.items.removed][0] as string;
    phone.peer.receive("laptop", state(laptop.peer.state));
    expect(phone.sent).toEqual([{ to: "laptop", message: { kind: "cleared", tags: [tag] } }]);
  });

  it("tells it about a removal in a slice too", () => {
    const { phone, laptop } = phoneForgot();
    const tag = [...laptop.peer.state.items.removed][0] as string;
    phone.peer.receive("laptop", { kind: "slice", count: 8, buckets: [0, 1, 2, 3, 4, 5, 6, 7], state: laptop.peer.state });
    expect(phone.sent).toEqual([{ to: "laptop", message: { kind: "cleared", tags: [tag] } }]);
  });

  it("says nothing when it left nothing out", () => {
    const { phone } = phoneForgot();
    phone.peer.receive("laptop", state(phone.peer.state));
    expect(phone.sent).toEqual([]);
  });

  it("names only removals: an add that comes without its removal is turned away without a word", () => {
    const { phone, stale } = phoneForgot();
    expect(stale.peer.items().map((item) => item.text)).toEqual(["item 0"]);
    phone.peer.receive("stale", state(stale.peer.state));
    expect(phone.sent).toEqual([]);
    expect(phone.peer.items()).toEqual([]);
  });

  it("names the tags in order, in messages of at most pieceSize", () => {
    const { phone, laptop } = phoneForgot(5, { pieceSize: 2 });
    const tags = [...laptop.peer.state.items.removed].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    phone.peer.receive("laptop", state(laptop.peer.state));
    expect(phone.sent.map((mail) => mail.message)).toEqual([
      { kind: "cleared", tags: tags.slice(0, 2) },
      { kind: "cleared", tags: tags.slice(2, 4) },
      { kind: "cleared", tags: tags.slice(4) },
    ]);
    expect(phone.sent.every((mail) => mail.to === "laptop")).toBe(true);
  });

  it("never puts more in a message than the wire format allows, whatever pieceSize is", () => {
    const { phone, laptop } = phoneForgot(1_500, { pieceSize: 100_000 });
    phone.peer.receive("laptop", state(laptop.peer.state));
    const sizes = phone.sent.map((mail) => (mail.message.kind === "cleared" ? mail.message.tags.length : -1));
    expect(sizes).toEqual([1_000, 500]);
  });

  it("does not tell a device that has its own name", () => {
    const { phone, laptop } = phoneForgot();
    phone.peer.receive("phone", state(laptop.peer.state));
    expect(phone.sent).toEqual([]);
  });
});

describe("a Peer that is told removals were forgotten", () => {
  it("learns that the sender held them", () => {
    const { laptop } = phoneForgot();
    const tag = [...laptop.peer.state.items.removed][0] as string;
    expect(laptop.peer.holdersOfRemoval(tag)).toEqual([]);
    laptop.peer.receive("phone", { kind: "cleared", tags: [tag] });
    expect(laptop.peer.holdersOfRemoval(tag)).toEqual(["phone"]);
    laptop.peer.receive("tablet", { kind: "cleared", tags: [tag] });
    expect(laptop.peer.holdersOfRemoval(tag)).toEqual(["phone", "tablet"]);
  });

  it("ignores a removal it does not hold", () => {
    const laptop = device("laptop");
    laptop.peer.receive("phone", { kind: "cleared", tags: ["1000:3:phone"] });
    expect(laptop.peer.holdersOfRemoval("1000:3:phone")).toEqual([]);
  });

  it("does not answer, so two devices cannot go on telling each other", () => {
    const { laptop } = phoneForgot();
    const tag = [...laptop.peer.state.items.removed][0] as string;
    laptop.sent.length = 0;
    laptop.peer.receive("tablet", { kind: "cleared", tags: [tag] });
    expect(laptop.sent).toEqual([]);
  });

  it("does not take a notice with its own name for a device's", () => {
    const { laptop } = phoneForgot();
    const tag = [...laptop.peer.state.items.removed][0] as string;
    laptop.peer.receive("laptop", { kind: "cleared", tags: [tag] });
    expect(laptop.peer.holdersOfRemoval(tag)).toEqual([]);
  });
});

describe("devices that forget a removal one after another", () => {
  it("let the last one forget it too, which it could not tell without the notices", () => {
    const roster = ["phone", "laptop", "tablet"];
    const phone = device("phone");
    const laptop = device("laptop");
    const tablet = device("tablet");
    const mesh: Record<string, Device> = { phone, laptop, tablet };
    const milk = phone.peer.add("milk");
    // Everyone gets the add, then the laptop removes it, and everyone greets everyone until they agree.
    const greetAll = () => {
      for (const [from, source] of Object.entries(mesh)) {
        for (const to of roster) if (to !== from) source.peer.hello(to);
      }
      pump(mesh);
    };
    greetAll();
    laptop.peer.remove(milk);
    greetAll();
    greetAll();
    const tag = [...laptop.peer.state.items.removed][0] as string;
    expect(phone.peer.digest()).toBe(laptop.peer.digest());
    expect(tablet.peer.digest()).toBe(laptop.peer.digest());

    // The phone and the tablet know all that is needed, and forget the removal.
    expect(phone.peer.clear(roster)).toBe(1);
    expect(tablet.peer.clear(roster)).toBe(1);
    expect(laptop.peer.state.items.removed.has(tag)).toBe(true);

    // The laptop starts again. It has its list, and none of what it had learned of the others, which
    // is not saved. They hold nothing of the removal now, so nothing they send could show that they did.
    const sent: Sent[] = [];
    const again = new Peer("laptop", new HybridClock("laptop", () => 2_000), (to, message) => sent.push({ to, message }), {
      state: laptop.peer.state,
      frontier: laptop.peer.frontier,
    });
    mesh.laptop = { peer: again, sent };
    expect(again.clearable(roster)).toEqual([]);

    again.hello("phone");
    again.hello("tablet");
    pump(mesh);
    // The phone and the tablet each said that they had held it, and now it can go from the laptop too.
    expect(again.holdersOfRemoval(tag)).toEqual(["phone", "tablet"]);
    expect(again.clearable(roster)).toEqual([tag]);
    expect(again.clear(roster)).toBe(1);
    expect(again.digest()).toBe(phone.peer.digest());
    expect(again.digest()).toBe(tablet.peer.digest());
  });
});
