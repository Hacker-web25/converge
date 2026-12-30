import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { bucketCount, bucketDigests } from "../src/buckets";
import { itemCount } from "../src/bundles";
import { Peer, type PeerOptions, type SyncMessage } from "../src/peer";
import { rosterDigest, type Roster } from "../src/roster";

const roster = (...names: string[]): Roster => new Set(names);
const PAIR = roster("phone", "laptop");
const PAIR_MARK = rosterDigest(PAIR);
const TRIO_MARK = rosterDigest(roster("phone", "laptop", "tablet"));

/** A phone and a laptop, which both count each other. The phone holds a removal of milk, the laptop holds it too. */
function devices(phoneRoster: Roster | null = PAIR, wholeStateUpTo = 64) {
  const sent: SyncMessage[] = [];
  const options = (r: Roster | null): PeerOptions => ({ ...(r ? { roster: r } : {}), wholeStateUpTo });
  const phone = new Peer("phone", new HybridClock("phone", () => 1_000), (_to, message) => sent.push(message), options(phoneRoster));
  const laptop = new Peer("laptop", new HybridClock("laptop", () => 1_000), () => {}, options(PAIR));
  const milk = phone.add("milk");
  phone.remove(milk);
  laptop.state = phone.state;
  return { phone, laptop, sent, tag: [...phone.state.items.removed][0] as string };
}

/** Each kind of message that shows a device holds a removal, written as the laptop would send it with a given mark. */
const KINDS: readonly { readonly name: string; readonly send: (d: ReturnType<typeof devices>, mark: string | undefined) => void }[] = [
  {
    name: "a state",
    send: ({ phone, laptop }, mark) =>
      phone.receive("laptop", { kind: "state", state: laptop.state, reply: false, ...(mark ? { rosterDigest: mark } : {}) }),
  },
  {
    name: "a slice",
    send: ({ phone, laptop }, mark) =>
      phone.receive("laptop", { kind: "slice", count: 8, buckets: [0, 1, 2, 3, 4, 5, 6, 7], state: laptop.state, ...(mark ? { rosterDigest: mark } : {}) }),
  },
  {
    name: "a greeting with the same list",
    send: ({ phone }, mark) =>
      phone.receive("laptop", { kind: "hello", digest: phone.digest(), ...(mark ? { rosterDigest: mark } : {}) }),
  },
  {
    name: "a notice that the removal was forgotten",
    send: ({ phone, tag }, mark) => phone.receive("laptop", { kind: "cleared", tags: [tag], ...(mark ? { rosterDigest: mark } : {}) }),
  },
];

describe("proof that a device holds a removal, with rosters", () => {
  it.each(KINDS.map((kind) => [kind.name, kind] as const))("counts from %s, when both count the same devices", (_name, kind) => {
    const d = devices();
    kind.send(d, PAIR_MARK);
    expect(d.phone.holdersOfRemoval(d.tag)).toEqual(["laptop"]);
    expect(d.phone.clearable(d.phone.members())).toEqual([d.tag]);
  });

  it.each(KINDS.map((kind) => [kind.name, kind] as const))("does not count from %s, when the sender counts another device too", (_name, kind) => {
    const d = devices();
    kind.send(d, TRIO_MARK);
    expect(d.phone.holdersOfRemoval(d.tag)).toEqual([]);
    expect(d.phone.clearable(d.phone.members())).toEqual([]);
  });

  it.each(KINDS.map((kind) => [kind.name, kind] as const))("does not count from %s, when the sender counts nobody", (_name, kind) => {
    const d = devices();
    kind.send(d, undefined);
    expect(d.phone.holdersOfRemoval(d.tag)).toEqual([]);
  });

  it.each(KINDS.map((kind) => [kind.name, kind] as const))("does not count from %s, when this device counts nobody and the sender counts two", (_name, kind) => {
    const d = devices(null);
    kind.send(d, PAIR_MARK);
    expect(d.phone.holdersOfRemoval(d.tag)).toEqual([]);
  });

  it.each(KINDS.map((kind) => [kind.name, kind] as const))("still counts from %s, as it always did, when neither device has a roster", (_name, kind) => {
    const d = devices(null);
    kind.send(d, undefined);
    expect(d.phone.holdersOfRemoval(d.tag)).toEqual(["laptop"]);
  });

  it("counts the groups of a summary that match, and only when the rosters agree", () => {
    const build = (mark: string) => {
      const d = devices(PAIR, 1);
      d.laptop.add("eggs");
      const summary: SyncMessage[] = [];
      const laptop = new Peer("laptop", new HybridClock("laptop", () => 1_000), (_to, message) => summary.push(message), {
        roster: PAIR,
        wholeStateUpTo: 1,
        state: d.laptop.state,
      });
      laptop.receive("phone", { kind: "hello", digest: d.phone.digest(), rosterDigest: PAIR_MARK });
      const found = summary.find((message) => message.kind === "summary");
      if (found?.kind !== "summary") throw new Error("no summary");
      d.phone.receive("laptop", { ...found, rosterDigest: mark });
      return { d };
    };
    const agreeing = build(PAIR_MARK);
    expect(agreeing.d.phone.holdersOfRemoval(agreeing.d.tag)).toEqual(["laptop"]);
    const other = build(TRIO_MARK);
    expect(other.d.phone.holdersOfRemoval(other.d.tag)).toEqual([]);
  });

  it("counts a summary of the very same list, which says the sender holds every removal, only when the rosters agree", () => {
    const summaryOf = (d: ReturnType<typeof devices>, mark: string): SyncMessage => {
      const count = bucketCount(itemCount(d.laptop.state));
      return { kind: "summary", digest: d.laptop.digest(), count, digests: bucketDigests(d.laptop.state, count), rosterDigest: mark };
    };
    const agreeing = devices();
    agreeing.phone.receive("laptop", summaryOf(agreeing, PAIR_MARK));
    expect(agreeing.phone.holdersOfRemoval(agreeing.tag)).toEqual(["laptop"]);
    const other = devices();
    other.phone.receive("laptop", summaryOf(other, TRIO_MARK));
    expect(other.phone.holdersOfRemoval(other.tag)).toEqual([]);
  });

  it("still takes in the list and the frontier from a sender that counts other devices, only not as proof of a removal", () => {
    const d = devices();
    const before = d.phone.seenBy("laptop").size;
    KINDS[0]!.send(d, TRIO_MARK);
    expect(d.phone.seenBy("laptop").size).toBeGreaterThan(before);
  });

  it("does not forget what an earlier agreement showed when the roster grows, and asks the new device to show it too", () => {
    const d = devices();
    KINDS[0]!.send(d, PAIR_MARK);
    expect(d.phone.clearable(d.phone.members())).toEqual([d.tag]);
    d.phone.admit("tablet");
    expect(d.phone.holdersOfRemoval(d.tag)).toEqual(["laptop"]);
    expect(d.phone.clearable(d.phone.members())).toEqual([]);
    d.phone.receive("tablet", { kind: "state", state: d.laptop.state, reply: false, rosterDigest: TRIO_MARK });
    expect(d.phone.clearable(d.phone.members())).toEqual([d.tag]);
  });

  describe("when another device knows of a device that this one does not", () => {
    it("is not enough for the laptop to say it holds the removal: the phone waits to hear who else counts, and then for that device", () => {
      const d = devices();
      // The laptop admitted the tablet and says it holds the removal, counting three.
      KINDS[0]!.send(d, TRIO_MARK);
      expect(d.phone.clearable(["laptop"])).toEqual([]);
      // The phone is told who the laptop counts. It still has no proof from the laptop under the roster it now has...
      d.phone.receive("laptop", { kind: "roster", roster: roster("phone", "laptop", "tablet"), reply: false });
      expect(d.phone.members()).toEqual(["laptop", "phone", "tablet"]);
      expect(d.phone.clearable(d.phone.members())).toEqual([]);
      // ...until the laptop speaks again, and then the tablet, which holds a list from before the removal, is the one that is waited for.
      KINDS[0]!.send(d, TRIO_MARK);
      expect(d.phone.holdersOfRemoval(d.tag)).toEqual(["laptop"]);
      expect(d.phone.clearable(d.phone.members())).toEqual([]);
      d.phone.receive("tablet", { kind: "state", state: d.laptop.state, reply: false, rosterDigest: TRIO_MARK });
      expect(d.phone.clearable(d.phone.members())).toEqual([d.tag]);
    });
  });
});
