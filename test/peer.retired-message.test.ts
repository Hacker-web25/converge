import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { MAX_MEMBERS, membersOf, type Roster } from "../src/roster";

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

/** A roster message that names the devices that were retired, when any were. */
function message(names: Roster, retired: Roster | undefined = undefined, reply = false): SyncMessage {
  return retired === undefined ? { kind: "roster", roster: names, reply } : { kind: "roster", roster: names, reply, retired };
}

const retiredIn = (sent: SyncMessage | undefined): string[] =>
  sent !== undefined && sent.kind === "roster" && sent.retired !== undefined ? membersOf(sent.retired) : [];

describe("receiving a roster that names retired devices", () => {
  it("joins the retired devices to its own, so a device that was retired stops counting", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet")));
    expect(peer.retiredDevices()).toEqual(["tablet"]);
    expect(peer.members()).toEqual(["laptop", "phone"]);
    expect(membersOf(peer.roster)).toEqual(["laptop", "phone", "tablet"]);
  });

  it("takes a retirement even when the roster adds nothing, and takes a name and its retirement together", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("phone", message(roster("laptop", "phone"), roster("phone")));
    expect(peer.retiredDevices()).toEqual(["phone"]);
    peer.receive("laptop", message(roster("laptop", "watch"), roster("watch")));
    expect(peer.retiredDevices()).toEqual(["phone", "watch"]);
    expect(membersOf(peer.roster)).toEqual(["laptop", "phone", "watch"]);
  });

  it("learns that it was retired itself, and then does not count itself", () => {
    const { peer } = peerAt("tablet", { roster: roster("phone", "tablet") });
    peer.receive("phone", message(roster("phone", "tablet"), roster("tablet")));
    expect(peer.isRetired()).toBe(true);
    expect(peer.isMember()).toBe(false);
  });

  it("never takes a retirement back, whatever it is sent afterwards", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    peer.receive("phone", message(roster("laptop", "phone", "tablet")));
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("phone")));
    peer.receive("phone", message(roster("laptop", "phone")));
    expect(peer.retiredDevices()).toEqual(["phone", "tablet"]);
    expect(peer.isRetired("tablet")).toBe(true);
  });

  it("does not take a retirement of a device that its own message does not name on the roster", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("phone", message(roster("laptop", "phone"), roster("zed")));
    expect(peer.retiredDevices()).toEqual([]);
    // Nor the rest of such a message: a roster that comes with a retirement that does not fit is not taken at all.
    peer.receive("phone", message(roster("laptop", "phone", "watch"), roster("zed")));
    expect(peer.members()).toEqual(["laptop", "phone"]);
  });

  it("takes the first roster it is sent, retired devices included, from anyone, when it has none", () => {
    const { peer } = peerAt("tablet", { joining: true });
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("laptop")));
    expect(peer.members()).toEqual(["phone", "tablet"]);
    expect(peer.retiredDevices()).toEqual(["laptop"]);
  });

  it("calls onRoster once with the roster and the retired devices, and not at all for a roster that adds nothing", () => {
    const seen: { roster: string[]; retired: string[] }[] = [];
    const { peer } = peerAt("laptop", {
      roster: roster("laptop", "phone", "tablet"),
      onRoster: (next, retired) => seen.push({ roster: membersOf(next), retired: membersOf(retired) }),
    });
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet")));
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet")));
    peer.receive("phone", message(roster("phone")));
    expect(seen).toEqual([{ roster: ["laptop", "phone", "tablet"], retired: ["tablet"] }]);
  });

  it("keeps what it held when onRoster throws, and takes the retirement at the sender's next greeting", () => {
    let full = true;
    const { peer } = peerAt("laptop", {
      roster: roster("laptop", "phone", "tablet"),
      onRoster: () => {
        if (full) throw new Error("full");
      },
    });
    expect(() => peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet")))).toThrow("full");
    expect(peer.retiredDevices()).toEqual([]);
    full = false;
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet")));
    expect(peer.retiredDevices()).toEqual(["tablet"]);
  });

  it("gets the same devices retired from rosters that arrive in any order", () => {
    // Sent by a device that is never retired, since a roster from a device that was retired is not believed.
    const names = roster("a", "b", "c", "d", "e");
    const parts = [message(names, roster("b")), message(names, roster("c")), message(names), message(names, roster("b", "d"))];
    const orders = [parts, [...parts].reverse(), [parts[2]!, parts[3]!, parts[0]!, parts[1]!]];
    const results = orders.map((order) => {
      const { peer } = peerAt("a", { roster: names });
      for (const next of order) peer.receive("e", next);
      return peer.retiredDevices().join(",");
    });
    expect(new Set(results)).toEqual(new Set(["b,c,d"]));
  });
});

describe("answering a roster, with retired devices", () => {
  it("sends its own back, retired devices named, when it was asked and the sender has not heard of a retirement", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), undefined, true));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.message).toEqual({ kind: "roster", roster: peer.roster, reply: false, retired: peer.retired });
    expect(retiredIn(sent[0]?.message)).toEqual(["tablet"]);
  });

  it("sends nothing back when it was asked and both the rosters and the retired devices are the same", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet") });
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet"), true));
    expect(sent).toEqual([]);
  });

  it("sends nothing back when the sender retired a device this device did not know of, since it takes the retirement and then holds what the sender holds", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    peer.receive("phone", message(roster("laptop", "phone", "tablet"), roster("tablet"), true));
    // It took the retirement, so what it holds is what the sender holds, and the sender lacks nothing.
    expect(peer.retiredDevices()).toEqual(["tablet"]);
    expect(sent).toEqual([]);
  });

  it("sends its own back when it holds a retirement that the sender lacks, though the rosters are the same", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet"), retired: roster("tablet", "phone") });
    peer.receive("tablet", message(roster("laptop", "phone", "tablet"), roster("tablet"), true));
    // The sender lacks the retirement of the phone, and it is told.
    expect(retiredIn(sent[0]?.message)).toEqual(["phone", "tablet"]);
  });

  it("names no retired devices in what it sends when it retired nobody, as it always sent", () => {
    const { peer, sent } = peerAt("phone");
    peer.found();
    peer.admit("laptop");
    expect(sent).toHaveLength(1);
    expect("retired" in (sent[0]?.message as object)).toBe(false);
  });
});

describe("the limit on a roster, with retired devices on it", () => {
  const names = (count: number) => Array.from({ length: count }, (_, i) => `d${String(i).padStart(3, "0")}`);

  it(`takes a roster of exactly ${MAX_MEMBERS} devices, some of them retired, and not one that names another`, () => {
    const { peer } = peerAt("d000");
    const full = roster(...names(MAX_MEMBERS));
    peer.receive("d000", message(full, roster("d001", "d002")));
    expect(peer.roster.size).toBe(MAX_MEMBERS);
    expect(peer.retiredDevices()).toEqual(["d001", "d002"]);
    // One more name would pass the limit, and the retirement that comes with it is not taken either.
    peer.receive("d000", message(roster(...names(MAX_MEMBERS), "e000"), roster("d003", "e000")));
    expect(peer.roster.size).toBe(MAX_MEMBERS);
    expect(peer.retiredDevices()).toEqual(["d001", "d002"]);
    // A retirement that fits is taken on a roster that is as big as it may be.
    peer.receive("d000", message(full, roster("d003")));
    expect(peer.retiredDevices()).toEqual(["d001", "d002", "d003"]);
  });
});
