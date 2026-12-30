import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { admitDevice, emptyRoster, MAX_MEMBERS, membersOf, type Roster } from "../src/roster";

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
const rosterMessage = (names: Roster, reply = false): SyncMessage => ({ kind: "roster", roster: names, reply });
const rosterOf = (message: SyncMessage): string[] => (message.kind === "roster" ? membersOf(message.roster) : []);

describe("admitting a device tells the roster", () => {
  it("sends the new roster to every other device on it, the new one included, and not to itself", () => {
    const { peer, sent } = peerAt("phone");
    peer.found();
    peer.admit("laptop");
    peer.admit("tablet");
    expect(sent.map(({ to, message }) => [to, message.kind, rosterOf(message)])).toEqual([
      ["laptop", "roster", ["laptop", "phone"]],
      ["laptop", "roster", ["laptop", "phone", "tablet"]],
      ["tablet", "roster", ["laptop", "phone", "tablet"]],
    ]);
  });

  it("asks for nothing back, so the answers are not answered", () => {
    const { peer, sent } = peerAt("phone");
    peer.found();
    peer.admit("laptop");
    expect(sent.every(({ message }) => message.kind === "roster" && !message.reply)).toBe(true);
  });

  it("says nothing when the device was on the roster already, or when a device founds one", () => {
    const { peer, sent } = peerAt("phone");
    peer.found();
    expect(sent).toEqual([]);
    peer.admit("laptop");
    sent.length = 0;
    peer.admit("laptop");
    expect(sent).toEqual([]);
  });

  it("has handed the roster to onRoster before any message that holds it is sent", () => {
    const order: string[] = [];
    const peer = new Peer("phone", new HybridClock("phone", () => 1_000), () => order.push("sent"), {
      onRoster: () => order.push("saved"),
    });
    peer.found();
    peer.admit("laptop");
    expect(order).toEqual(["saved", "saved", "sent"]);
  });

  it("sends nothing when onRoster throws, and the roster is not changed", () => {
    const { peer, sent } = peerAt("phone", { roster: roster("phone"), onRoster: () => { throw new Error("full"); } });
    expect(() => peer.admit("laptop")).toThrow("full");
    expect(sent).toEqual([]);
    expect(peer.members()).toEqual(["phone"]);
  });
});

describe("receiving a roster", () => {
  it("joins it to its own when it comes from a device on the roster", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("phone", rosterMessage(roster("phone", "tablet")));
    expect(peer.members()).toEqual(["laptop", "phone", "tablet"]);
  });

  it("never takes anything off the roster, whatever it is sent", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    peer.receive("phone", rosterMessage(roster("phone")));
    peer.receive("phone", rosterMessage(emptyRoster()));
    expect(peer.members()).toEqual(["laptop", "phone", "tablet"]);
  });

  it("does not take one from a device that is not on the roster", () => {
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("stranger", rosterMessage(roster("stranger", "laptop", "phone", "mallory")));
    expect(peer.members()).toEqual(["laptop", "phone"]);
  });

  it("takes the first one it is sent, from anyone, when it has none", () => {
    const { peer } = peerAt("tablet", { joining: true });
    peer.receive("phone", rosterMessage(roster("phone", "tablet")));
    expect(peer.members()).toEqual(["phone", "tablet"]);
    // And from then on only from a device on it.
    peer.receive("stranger", rosterMessage(roster("stranger", "mallory")));
    expect(peer.members()).toEqual(["phone", "tablet"]);
  });

  it("calls onRoster once with a roster that adds something, and not at all for one that adds nothing or comes twice", () => {
    const seen: string[][] = [];
    const { peer } = peerAt("laptop", { roster: roster("laptop", "phone"), onRoster: (next) => seen.push(membersOf(next)) });
    peer.receive("phone", rosterMessage(roster("phone", "tablet")));
    peer.receive("phone", rosterMessage(roster("phone", "tablet")));
    peer.receive("phone", rosterMessage(roster("phone")));
    expect(seen).toEqual([["laptop", "phone", "tablet"]]);
  });

  it("keeps its roster when onRoster throws, and lets the error out for the sender's next greeting to make up for", () => {
    let full = true;
    const { peer } = peerAt("laptop", {
      roster: roster("laptop", "phone"),
      onRoster: () => {
        if (full) throw new Error("full");
      },
    });
    expect(() => peer.receive("phone", rosterMessage(roster("phone", "tablet")))).toThrow("full");
    expect(peer.members()).toEqual(["laptop", "phone"]);
    full = false;
    peer.receive("phone", rosterMessage(roster("phone", "tablet")));
    expect(peer.members()).toEqual(["laptop", "phone", "tablet"]);
  });

  it("does not take a roster that would be larger than the limit, and goes on holding its own", () => {
    let near = emptyRoster();
    for (let i = 0; i < MAX_MEMBERS - 1; i++) near = admitDevice(near, `d${String(i).padStart(3, "0")}`);
    near = admitDevice(near, "laptop");
    const { peer } = peerAt("laptop", { roster: near });
    peer.receive("d000", rosterMessage(roster("d000", "new-1", "new-2")));
    expect(peer.roster).toBe(near);
    peer.receive("d000", rosterMessage(roster("d000", "new-1")));
    expect(peer.roster.size).toBe(MAX_MEMBERS);
    expect(peer.isMember("new-1")).toBe(false);
  });

  it("takes rosters in any order, and gets the same roster", () => {
    const parts = [roster("a", "b"), roster("b", "c"), roster("a", "d"), roster("c", "e")];
    const orders = [parts, [...parts].reverse(), [parts[2]!, parts[0]!, parts[3]!, parts[1]!]];
    const results = orders.map((order) => {
      const { peer } = peerAt("a", { roster: roster("a", "b", "c") });
      for (const next of order) peer.receive("b", rosterMessage(next));
      return peer.members().join(",");
    });
    expect(new Set(results)).toEqual(new Set(["a,b,c,d,e"]));
  });
});

describe("answering a roster", () => {
  it("sends its own back, without asking for another, when it was asked and the sender lacks something", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    peer.receive("phone", rosterMessage(roster("laptop", "phone"), true));
    expect(sent).toEqual([{ to: "phone", message: { kind: "roster", roster: peer.roster, reply: false } }]);
    expect(rosterOf(sent[0]!.message)).toEqual(["laptop", "phone", "tablet"]);
  });

  it("sends nothing back when it was asked and the two rosters are the same", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("phone", rosterMessage(roster("laptop", "phone"), true));
    expect(sent).toEqual([]);
  });

  it("sends nothing back when it was not asked, whatever the sender lacks", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    peer.receive("phone", rosterMessage(roster("laptop"), false));
    expect(sent).toEqual([]);
  });

  it("sends back the roster it ended with, which holds what the sender had, when the sender had something new too", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("phone", rosterMessage(roster("phone", "watch"), true));
    expect(rosterOf(sent[0]!.message)).toEqual(["laptop", "phone", "watch"]);
  });

  it("answers a device that is not on its roster with its own and takes nothing from it, so that device learns who counts", () => {
    const { peer, sent } = peerAt("laptop", { roster: roster("laptop", "phone") });
    peer.receive("stranger", rosterMessage(emptyRoster(), true));
    expect(rosterOf(sent[0]!.message)).toEqual(["laptop", "phone"]);
    expect(peer.members()).toEqual(["laptop", "phone"]);
  });

  it("never answers an answer, so two devices cannot keep it going", () => {
    const laptop = peerAt("laptop", { roster: roster("laptop", "phone", "tablet") });
    const phone = peerAt("phone", { roster: roster("laptop", "phone") });
    phone.peer.receive("laptop", rosterMessage(laptop.peer.roster, true));
    // The phone took the laptop's roster and has nothing the laptop lacks.
    expect(phone.sent).toEqual([]);
    laptop.peer.receive("phone", rosterMessage(roster("laptop", "phone"), false));
    expect(laptop.sent).toEqual([]);
  });
});
