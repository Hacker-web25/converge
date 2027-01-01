import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { membersOf, rosterDigest, type Roster } from "../src/roster";

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

function peerAt(id: string, options: PeerOptions = {}) {
  const sent: Sent[] = [];
  const peer = new Peer(id, new HybridClock(id, () => 1_000), (to, message) => sent.push({ to, message }), options);
  return { peer, sent };
}

const roster = (...names: string[]): Roster => new Set(names);

describe("Peer.retire", () => {
  it("takes a device off the ones that count, says so, and leaves its name on the roster", () => {
    const { peer } = peerAt("phone", { roster: roster("laptop", "phone", "tablet") });
    expect(peer.retire("tablet")).toBe(true);
    expect(peer.isRetired("tablet")).toBe(true);
    expect(peer.members()).toEqual(["laptop", "phone"]);
    expect(membersOf(peer.roster)).toEqual(["laptop", "phone", "tablet"]);
    expect(peer.retiredDevices()).toEqual(["tablet"]);
  });

  it("says no, and sends nothing, when the device was retired already", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop", "phone") });
    peer.retire("laptop");
    sent.length = 0;
    expect(peer.retire("laptop")).toBe(false);
    expect(sent).toEqual([]);
  });

  it("can retire one device after another, and the roster object does not change", () => {
    const { peer } = peerAt("phone", { roster: roster("a", "b", "phone") });
    const before = peer.roster;
    peer.retire("a");
    peer.retire("b");
    expect(peer.roster).toBe(before);
    expect(peer.retiredDevices()).toEqual(["a", "b"]);
    expect(peer.members()).toEqual(["phone"]);
  });

  it("makes a new set of retired devices and leaves the one it had alone", () => {
    const { peer } = peerAt("phone", { roster: roster("a", "b", "phone") });
    peer.retire("a");
    const before = peer.retired;
    peer.retire("b");
    expect(peer.retired).not.toBe(before);
    expect(membersOf(before)).toEqual(["a"]);
  });

  it("refuses a device that is not on the roster, so a mistyped name retires nobody, and changes nothing", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop", "phone") });
    expect(() => peer.retire("laptpo")).toThrow(RangeError);
    expect(() => peer.retire("laptpo")).toThrow(/not on the roster/);
    expect(peer.retiredDevices()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refuses to retire itself, since the device that retires is the one that keeps counting", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop", "phone") });
    expect(() => peer.retire("phone")).toThrow(RangeError);
    expect(() => peer.retire("phone")).toThrow(/cannot retire itself/);
    expect(peer.isRetired()).toBe(false);
    expect(sent).toEqual([]);
  });

  it("is refused for a device that does not count: one that is not managed, one that is joining, and one that was retired", () => {
    expect(() => peerAt("phone").peer.retire("laptop")).toThrow(/phone does not count/);
    expect(() => peerAt("phone", { joining: true }).peer.retire("laptop")).toThrow(/phone does not count/);
    const retired = peerAt("phone", { roster: roster("laptop", "phone"), retired: roster("phone") });
    expect(() => retired.peer.retire("laptop")).toThrow(/phone does not count/);
    expect(retired.peer.retiredDevices()).toEqual(["phone"]);
    expect(retired.sent).toEqual([]);
  });

  it("can leave a device counting nobody but itself", () => {
    const { peer } = peerAt("phone", { roster: roster("laptop", "phone") });
    peer.retire("laptop");
    expect(peer.members()).toEqual(["phone"]);
    expect(peer.isMember()).toBe(true);
  });

  it("changes the fingerprint to that of a roster that never had the device", () => {
    const { peer } = peerAt("phone", { roster: roster("laptop", "phone", "tablet") });
    const before = peer.rosterDigest();
    peer.retire("tablet");
    expect(peer.rosterDigest()).not.toBe(before);
    expect(peer.rosterDigest()).toBe(rosterDigest(roster("laptop", "phone")));
  });
});

describe("retiring tells the roster", () => {
  it("sends every other device on the roster, the retired one included and not itself, the roster and who was retired", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop", "phone", "tablet") });
    peer.retire("tablet");
    expect(sent.map(({ to }) => to)).toEqual(["laptop", "tablet"]);
    for (const { message } of sent) {
      expect(message).toEqual({ kind: "roster", roster: peer.roster, reply: false, retired: peer.retired });
    }
  });

  it("asks for nothing back, so the answers are not answered", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop", "phone") });
    peer.retire("laptop");
    expect(sent.every(({ message }) => message.kind === "roster" && !message.reply)).toBe(true);
  });

  it("has handed the roster and the retired devices to onRoster before any message that holds them is sent", () => {
    const order: string[] = [];
    const seen: { roster: string[]; retired: string[] }[] = [];
    const peer = new Peer("phone", new HybridClock("phone", () => 1_000), () => order.push("sent"), {
      roster: roster("laptop", "phone", "tablet"),
      onRoster: (next, retired) => {
        order.push("saved");
        seen.push({ roster: membersOf(next), retired: membersOf(retired) });
      },
    });
    peer.retire("tablet");
    expect(order).toEqual(["saved", "sent", "sent"]);
    expect(seen).toEqual([{ roster: ["laptop", "phone", "tablet"], retired: ["tablet"] }]);
  });

  it("sends nothing, and retires nobody, when onRoster throws", () => {
    const { peer, sent } = peerAt("phone", {
      roster: roster("laptop", "phone", "tablet"),
      onRoster: () => {
        throw new Error("full");
      },
    });
    expect(() => peer.retire("tablet")).toThrow("full");
    expect(sent).toEqual([]);
    expect(peer.retiredDevices()).toEqual([]);
    expect(peer.members()).toEqual(["laptop", "phone", "tablet"]);
  });

  it("is learned by a device that hears the message, and by one that was retired, which then knows it", () => {
    const phone = peerAt("phone", { roster: roster("laptop", "phone", "tablet") });
    const laptop = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    const tablet = peerAt("tablet", { roster: roster("laptop", "phone", "tablet") });
    phone.peer.retire("tablet");
    for (const { to, message } of phone.sent) {
      (to === "laptop" ? laptop : tablet).peer.receive("phone", message);
    }
    expect(laptop.peer.isRetired("tablet")).toBe(true);
    expect(laptop.peer.members()).toEqual(["laptop", "phone"]);
    expect(tablet.peer.isRetired()).toBe(true);
    expect(tablet.peer.isMember()).toBe(false);
    expect(laptop.peer.rosterDigest()).toBe(phone.peer.rosterDigest());
  });
});

describe("Peer.admit and a retired device", () => {
  it("refuses to admit a device that was retired, for good, and changes nothing", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    expect(() => peer.admit("tablet")).toThrow(RangeError);
    expect(() => peer.admit("tablet")).toThrow(/retired.*cannot be admitted again/);
    expect(peer.members()).toEqual(["laptop", "phone"]);
    expect(sent).toEqual([]);
  });

  it("refuses it after the device retired it itself, and still admits a device that was never on the roster", () => {
    const { peer } = peerAt("phone", { roster: roster("laptop", "phone") });
    peer.retire("laptop");
    expect(() => peer.admit("laptop")).toThrow(/cannot be admitted again/);
    expect(peer.admit("watch")).toBe(true);
    expect(peer.members()).toEqual(["phone", "watch"]);
  });

  it("says no, as it always did, for a device that counts already", () => {
    const { peer } = peerAt("phone", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    expect(peer.admit("laptop")).toBe(false);
  });
});
