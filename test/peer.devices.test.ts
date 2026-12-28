import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { emptyFrontier, observe } from "../src/frontier";
import { Peer, type SyncMessage } from "../src/peer";

function peerAt(id: string, wall: number, options: ConstructorParameters<typeof Peer>[3] = {}): Peer {
  return new Peer(id, new HybridClock(id, () => wall), () => {}, options);
}

const state = (peer: Peer): SyncMessage => ({ kind: "state", state: peer.state, reply: false });
const hello = (peer: Peer): SyncMessage => ({ kind: "hello", digest: peer.digest() });

describe("the devices a Peer knows of", () => {
  it("knows of none before anything has happened, and not of itself after it writes", () => {
    const phone = peerAt("phone", 1_000);
    expect(phone.devices()).toEqual([]);
    phone.add("milk");
    expect(phone.devices()).toEqual([]);
  });

  it("knows of the devices it holds a stamp from", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    const tablet = peerAt("tablet", 3_000);
    tablet.add("tea");
    laptop.receive("tablet", state(tablet));
    laptop.add("eggs");
    phone.receive("laptop", state(laptop));
    expect(phone.devices()).toEqual(["laptop", "tablet"]);
  });

  it("knows of a device that has sent it a checklist with nothing in it", () => {
    const phone = peerAt("phone", 1_000);
    phone.receive("laptop", state(peerAt("laptop", 2_000)));
    expect(phone.devices()).toEqual(["laptop"]);
    expect(phone.seenBy("laptop").size).toBe(0);
  });

  it("knows of a device that has only said hello with the same checklist, even an empty one", () => {
    const phone = peerAt("phone", 1_000);
    phone.receive("laptop", hello(phone));
    expect(phone.devices()).toEqual(["laptop"]);
  });

  it("does not know of a device that said hello with a checklist that is not its own", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    phone.receive("laptop", { kind: "hello", digest: "00000000000000" });
    expect(phone.devices()).toEqual([]);
  });

  it("knows of a device from the stamp in its frontier even when a newer write has replaced it in the list", () => {
    const phone = peerAt("phone", 1_000, { frontier: observe(emptyFrontier(), { wall: 500, counter: 0, node: "tablet" }) });
    expect(phone.devices()).toEqual(["tablet"]);
  });

  it("lists each once, in the order of the characters in their names", () => {
    const phone = peerAt("phone", 1_000);
    for (const name of ["b", "a", "B", "b"]) phone.receive(name, state(peerAt(name, 2_000)));
    expect(phone.devices()).toEqual(["B", "a", "b"]);
  });
});

describe("the devices a Peer is not known to have caught up with", () => {
  it("is nobody when it knows of nobody, or has nothing to give", () => {
    const phone = peerAt("phone", 1_000);
    expect(phone.behind()).toEqual([]);
    phone.receive("laptop", state(peerAt("laptop", 2_000)));
    expect(phone.behind()).toEqual([]);
  });

  it("includes a device it knows of only by a stamp, until that device is heard from", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    laptop.add("eggs");
    phone.receive("tablet", state(laptop)); // the laptop's items, brought by someone else
    expect(phone.devices()).toEqual(["laptop", "tablet"]);
    expect(phone.behind()).toEqual(["laptop"]);
  });

  it("drops a device once it has shown that it holds everything, and takes it back when this device writes again", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    phone.receive("laptop", hello(phone));
    expect(phone.behind()).toEqual([]);
    phone.add("eggs");
    expect(phone.behind()).toEqual(["laptop"]);
  });

  it("does not include a device that holds more than this one", () => {
    const phone = peerAt("phone", 1_000);
    const laptop = peerAt("laptop", 2_000);
    phone.add("milk");
    laptop.receive("phone", state(phone));
    laptop.add("eggs");
    phone.receive("laptop", state(laptop));
    expect(phone.behind()).toEqual([]);
  });

  it("lists them in the order of their names", () => {
    const phone = peerAt("phone", 1_000);
    phone.add("milk");
    for (const name of ["zed", "amy", "kim"]) phone.receive(name, state(peerAt(name, 2_000)));
    expect(phone.behind()).toEqual(["amy", "kim", "zed"]);
  });

  it("does not count a stamp that a newer write has replaced, which no device could be missing", () => {
    // The tablet's last write is in this device's frontier but no longer in its checklist.
    const frontier = observe(emptyFrontier(), { wall: 9_000, counter: 0, node: "tablet" });
    const phone = peerAt("phone", 10_000, { frontier });
    phone.add("milk");
    phone.receive("laptop", hello(phone));
    expect(phone.devices()).toEqual(["laptop", "tablet"]);
    expect(phone.behind()).toEqual(["tablet"]); // the laptop holds the whole checklist; the tablet has not been heard from
  });
});
