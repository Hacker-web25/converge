import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { membersOf, type Roster } from "../src/roster";

const roster = (...names: string[]): Roster => new Set(names);

/** A few devices joined by a network that delivers everything at once, in order, and can leave a device out of it. */
class Mesh {
  readonly peers = new Map<string, Peer>();
  readonly sent: { from: string; to: string; message: SyncMessage }[] = [];
  private readonly queue: { from: string; to: string; message: SyncMessage }[] = [];
  readonly cutOff = new Set<string>();

  add(id: string, options: PeerOptions = {}): Peer {
    const peer = new Peer(id, new HybridClock(id, () => 1_000), (to, message) => {
      this.sent.push({ from: id, to, message });
      this.queue.push({ from: id, to, message });
    }, options);
    this.peers.set(id, peer);
    return peer;
  }

  peer(id: string): Peer {
    const peer = this.peers.get(id);
    if (!peer) throw new Error(`no device ${id}`);
    return peer;
  }

  /** Deliver what is in flight, and what that sets off, until nothing is. A device that is cut off neither sends nor hears. */
  flush(): void {
    for (let guard = 0; this.queue.length > 0 && guard < 10_000; guard++) {
      const next = this.queue.shift();
      if (!next || this.cutOff.has(next.from) || this.cutOff.has(next.to)) continue;
      this.peer(next.to).receive(next.from, next.message);
    }
  }

  /** Every device greets every other once, and what follows is delivered. */
  greetAll(): void {
    for (const from of this.peers.keys()) {
      if (this.cutOff.has(from)) continue;
      for (const to of this.peers.keys()) {
        if (from !== to) this.peer(from).hello(to);
      }
    }
    this.flush();
  }
}

const ALL = roster("laptop", "phone", "tablet");

/** Three devices that all count each other, with the tablet cut off and the milk removed by the phone. */
function threeWithTabletGone(options: PeerOptions = {}) {
  const mesh = new Mesh();
  mesh.add("phone", { roster: ALL, ...options });
  mesh.add("laptop", { roster: ALL, ...options });
  mesh.add("tablet", { roster: ALL, ...options });
  const phone = mesh.peer("phone");
  const milk = phone.add("milk");
  // Twice, so that each device has been seen to hold the same list and knows of the others.
  mesh.greetAll();
  mesh.greetAll();
  mesh.cutOff.add("tablet");
  phone.remove(milk);
  mesh.greetAll();
  return { mesh, milk };
}

describe("a device that retired another", () => {
  it("gives it no list, and takes none from it, whole: nothing in what it sends is merged, learned or answered", () => {
    const mesh = new Mesh();
    const phone = mesh.add("phone", { roster: ALL, retired: roster("tablet") });
    const tablet = mesh.add("tablet", { roster: ALL });
    tablet.add("eggs");
    mesh.sent.length = 0;
    tablet.hello("phone");
    mesh.flush();
    // The phone answers the greeting with the roster, so the tablet can learn, and with nothing of the list.
    expect(mesh.sent.filter(({ from }) => from === "phone").map(({ message }) => message.kind)).toEqual(["roster"]);
    tablet.receive("phone", { kind: "state", state: phone.state, reply: true });
    phone.receive("tablet", { kind: "state", state: tablet.state, reply: true });
    expect(phone.items()).toEqual([]);
    expect(mesh.sent.filter(({ from, message }) => from === "phone" && message.kind === "state")).toEqual([]);
  });

  it("does not take a list from a device that was retired, sent as a state or as a slice", () => {
    const mesh = new Mesh();
    const phone = mesh.add("phone", { roster: ALL, retired: roster("tablet") });
    const tablet = mesh.add("tablet", { roster: ALL });
    tablet.add("eggs");
    const before = phone.state;
    phone.receive("tablet", { kind: "state", state: tablet.state, reply: false });
    phone.receive("tablet", { kind: "slice", count: 8, buckets: [0, 1, 2, 3, 4, 5, 6, 7], state: tablet.state });
    expect(phone.state).toBe(before);
    expect(phone.seenBy("tablet").size).toBe(0);
  });

  it("does not hear a retired device as someone who wants to join, since it can never be admitted", () => {
    const heard: string[] = [];
    const mesh = new Mesh();
    const phone = mesh.add("phone", { roster: ALL, retired: roster("tablet"), onJoinRequest: (device) => heard.push(device) });
    const tablet = mesh.add("tablet", { roster: ALL });
    const stranger = mesh.add("watch", { joining: true });
    tablet.hello("phone");
    stranger.hello("phone");
    mesh.flush();
    expect(heard).toEqual(["watch"]);
    expect(phone.isMember("watch")).toBe(false);
  });

  it("does not believe a roster from a device that was retired, and so does not let it admit anyone", () => {
    const mesh = new Mesh();
    const phone = mesh.add("phone", { roster: ALL, retired: roster("tablet") });
    phone.receive("tablet", { kind: "roster", roster: roster("laptop", "phone", "tablet", "mallory"), reply: false });
    phone.receive("tablet", { kind: "roster", roster: ALL, reply: false, retired: roster("laptop") });
    expect(phone.members()).toEqual(["laptop", "phone"]);
    expect(phone.retiredDevices()).toEqual(["tablet"]);
  });

  it("does not count a retired device behind, since nothing is waiting for it", () => {
    const { mesh } = threeWithTabletGone();
    const phone = mesh.peer("phone");
    // A removal adds no stamp, so it is an item added while the tablet is gone that leaves the tablet behind.
    phone.add("bread");
    expect(phone.behind()).toContain("tablet");
    phone.retire("tablet");
    expect(phone.behind()).not.toContain("tablet");
    expect(phone.devices()).toContain("tablet");
  });
});

describe("a device that was retired", () => {
  it("takes no list from anyone and gives none, whatever the others send, once it has learned it", () => {
    const mesh = new Mesh();
    const tablet = mesh.add("tablet", { roster: ALL, retired: roster("tablet") });
    const phone = mesh.add("phone", { roster: ALL });
    phone.add("milk");
    tablet.receive("phone", { kind: "state", state: phone.state, reply: true });
    expect(tablet.items()).toEqual([]);
    tablet.add("eggs");
    mesh.sent.length = 0;
    tablet.receive("phone", { kind: "hello", digest: phone.digest() });
    expect(mesh.sent.map(({ message }) => message.kind)).not.toContain("state");
    expect(mesh.sent.map(({ message }) => message.kind)).not.toContain("summary");
  });

  it("is told who counts when it greets a device that retired it, and then knows it was retired", () => {
    const mesh = new Mesh();
    mesh.add("phone", { roster: ALL, retired: roster("tablet") });
    const tablet = mesh.add("tablet", { roster: ALL });
    expect(tablet.isRetired()).toBe(false);
    tablet.hello("phone");
    mesh.flush();
    expect(tablet.isRetired()).toBe(true);
    expect(tablet.members()).toEqual(["laptop", "phone"]);
  });

  it("cannot admit or retire anyone, and forgets nothing", () => {
    const { peer } = { peer: new Peer("tablet", new HybridClock("tablet", () => 1_000), () => {}, { roster: ALL, retired: roster("tablet") }) };
    expect(() => peer.admit("watch")).toThrow(/tablet was retired, so it cannot admit watch/);
    expect(() => peer.retire("laptop")).toThrow(/tablet does not count/);
    peer.add("eggs");
    expect(peer.clearable()).toEqual([]);
    expect(peer.clear()).toBe(0);
  });
});

describe("a device that was retired after it had proof of what the others hold", () => {
  it("could have forgotten the removal before it heard, and forgets nothing once it has", () => {
    const mesh = new Mesh();
    for (const id of ["phone", "laptop", "tablet"]) mesh.add(id, { roster: ALL });
    const phone = mesh.peer("phone");
    const tablet = mesh.peer("tablet");
    const milk = phone.add("milk");
    mesh.greetAll();
    mesh.greetAll();
    phone.remove(milk);
    mesh.greetAll();
    mesh.greetAll();
    // Everyone holds the removal and has said so, at the fingerprint of all three.
    expect(tablet.clearable()).toHaveLength(1);
    phone.retire("tablet");
    mesh.flush();
    expect(tablet.isRetired()).toBe(true);
    // The proof is still in hand, and it is not its to use: a device that does not count forgets nothing.
    expect(tablet.clearable()).toEqual([]);
    expect(tablet.clear()).toBe(0);
    expect(tablet.state.items.removed.size).toBe(1);
  });
});

describe("a device that was retired and a device that wants to join", () => {
  it("does not tell whoever runs it that the device wants to join, since nothing it could do would admit it", () => {
    const heard: string[] = [];
    const mesh = new Mesh();
    const tablet = mesh.add("tablet", { roster: ALL, retired: roster("tablet"), onJoinRequest: (device) => heard.push(device) });
    const stranger = mesh.add("watch", { joining: true });
    stranger.hello("tablet");
    mesh.flush();
    expect(heard).toEqual([]);
    // It does still answer the stranger with the roster, which is how a device that is joining finds out who counts.
    expect(mesh.sent.filter(({ from, to }) => from === "tablet" && to === "watch").map(({ message }) => message.kind)).toEqual(["roster"]);
  });

  it("tells whoever runs a device that counts, for a device that wants to join, once and for each greeting", () => {
    const heard: string[] = [];
    const mesh = new Mesh();
    mesh.add("phone", { roster: ALL, retired: roster("tablet"), onJoinRequest: (device) => heard.push(device) });
    const stranger = mesh.add("watch", { joining: true });
    stranger.hello("phone");
    stranger.hello("phone");
    mesh.flush();
    expect(heard).toEqual(["watch", "watch"]);
  });
});

describe("forgetting when a device was retired", () => {
  it("is held up by a device that does not answer, until it is retired, and then the removal is ready", () => {
    const { mesh, milk } = threeWithTabletGone();
    const phone = mesh.peer("phone");
    const laptop = mesh.peer("laptop");
    expect(laptop.state.items.removed.size).toBe(1);
    expect(phone.clearable()).toEqual([]);
    phone.retire("tablet");
    mesh.flush();
    // The laptop learned of the retirement from the phone, so both now count the same two devices.
    expect(laptop.members()).toEqual(["laptop", "phone"]);
    expect(phone.clearable()).toEqual([]);
    mesh.greetAll();
    expect(phone.clearable()).toHaveLength(1);
    expect(laptop.clearable()).toHaveLength(1);
    expect(phone.clear()).toBe(1);
    expect(laptop.clear()).toBe(1);
    expect(phone.items().map((item) => item.id)).not.toContain(milk);
    expect(phone.state.items.removed.size).toBe(0);
  });

  it("does not count proof from a device that has not heard of the retirement, and counts it once that device has", () => {
    const { mesh } = threeWithTabletGone();
    const phone = mesh.peer("phone");
    const laptop = mesh.peer("laptop");
    // The phone retires the tablet, and the message that says so is lost on the way to the laptop.
    mesh.cutOff.add("laptop");
    phone.retire("tablet");
    mesh.flush();
    mesh.cutOff.delete("laptop");
    expect(laptop.members()).toEqual(["laptop", "phone", "tablet"]);
    // The laptop greets with a fingerprint of the three devices it counts, and the phone counts two, so that is not proof.
    laptop.hello("phone");
    mesh.flush();
    // The greeting was answered with the phone's roster, which is how the laptop hears of the retirement.
    expect(laptop.members()).toEqual(["laptop", "phone"]);
    expect(phone.clearable()).toEqual([]);
    laptop.hello("phone");
    mesh.flush();
    expect(phone.clearable()).toHaveLength(1);
  });

  it("forgets nothing when it is the device that was retired and the others go on without it", () => {
    const { mesh } = threeWithTabletGone();
    mesh.peer("phone").retire("tablet");
    mesh.flush();
    mesh.cutOff.delete("tablet");
    mesh.greetAll();
    expect(mesh.peer("tablet").isRetired()).toBe(true);
    expect(mesh.peer("tablet").clearable()).toEqual([]);
  });
});

describe("a retired device that comes back with what the others forgot", () => {
  /** The tablet holds the milk, alive, and never saw it removed. The phone and the laptop removed it, and forgot. */
  function returning(options: PeerOptions = {}) {
    const { mesh, milk } = threeWithTabletGone(options);
    const phone = mesh.peer("phone");
    const laptop = mesh.peer("laptop");
    phone.retire("tablet");
    mesh.flush();
    mesh.greetAll();
    expect(phone.clear()).toBe(1);
    expect(laptop.clear()).toBe(1);
    mesh.greetAll();
    return { mesh, milk, phone, laptop, tablet: mesh.peer("tablet") };
  }

  it("does not bring the item back on any device, in however many rounds of greetings, though the devices forgot nothing of what they forgot", () => {
    const { mesh, phone, laptop, tablet } = returning({ maxCleared: 0 });
    expect(tablet.items().map((item) => item.text)).toEqual(["milk"]);
    mesh.cutOff.delete("tablet");
    for (let round = 0; round < 10; round++) mesh.greetAll();
    expect(phone.items()).toEqual([]);
    expect(laptop.items()).toEqual([]);
    expect(phone.state.items.removed.size).toBe(0);
    expect(laptop.state.items.removed.size).toBe(0);
    // The tablet learned why it hears nothing, and still holds what it held.
    expect(tablet.isRetired()).toBe(true);
    expect(tablet.items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("does bring it back when the device it came back to was never told it was retired, and only its memory of what it forgot is missing", () => {
    // The control: the same devices, the same milk, and a roster that is given by hand and leaves the tablet off.
    const { mesh } = threeWithTabletGone({ maxCleared: 0 });
    const phone = mesh.peer("phone");
    const laptop = mesh.peer("laptop");
    mesh.greetAll();
    expect(phone.clear(["phone", "laptop"])).toBe(1);
    expect(laptop.clear(["phone", "laptop"])).toBe(1);
    mesh.cutOff.delete("tablet");
    for (let round = 0; round < 10; round++) mesh.greetAll();
    expect(phone.items().map((item) => item.text)).toEqual(["milk"]);
    expect(laptop.items().map((item) => item.text)).toEqual(["milk"]);
  });
});

describe("the fingerprint of the devices that count, when devices are retired", () => {
  it("is the same for two devices that retired the same device however they heard of it", () => {
    const viaAdmit = new Mesh();
    const a = viaAdmit.add("a");
    a.found();
    a.admit("b");
    a.admit("c");
    a.retire("c");
    const b = new Peer("b", new HybridClock("b", () => 1_000), () => {}, { roster: roster("a", "b", "c") });
    b.receive("a", { kind: "roster", roster: a.roster, reply: false, retired: a.retired });
    expect(b.rosterDigest()).toBe(a.rosterDigest());
    expect(membersOf(b.roster)).toEqual(membersOf(a.roster));
  });
});
