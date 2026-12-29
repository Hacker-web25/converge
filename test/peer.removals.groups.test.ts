import { describe, expect, it } from "vitest";
import { bucketDigests, bucketOf, differingBuckets } from "../src/buckets";
import { HybridClock } from "../src/clock";
import { Peer, type SyncMessage } from "../src/peer";

type Summary = Extract<SyncMessage, { kind: "summary" }>;

const ONE_ITEM_AT_MOST = { wholeStateUpTo: 1 };

/**
 * A phone that has only just started and a laptop that has removed "milk". They hold the same item,
 * but the laptop has added "eggs" too, so their fingerprints as wholes do not match. The phone has
 * heard nothing yet about what the laptop holds, and is sent the laptop's summary of its list.
 */
function phoneAndLaptopThatDifferOnlyInEggs() {
  const fromLaptop: SyncMessage[] = [];
  const phone = new Peer("phone", new HybridClock("phone", () => 1_000), () => {});
  // With more than one item, the laptop answers a greeting with a summary of its groups, not with the whole list.
  const laptop = new Peer("laptop", new HybridClock("laptop", () => 1_000), (_to, message) => fromLaptop.push(message), ONE_ITEM_AT_MOST);
  const milk = laptop.add("milk");
  laptop.remove(milk);
  phone.state = laptop.state;
  const tag = [...laptop.state.items.removed][0] as string;
  const eggs = laptop.add("eggs");
  fromLaptop.length = 0;

  // The phone says what it has; the laptop sees that it differs and answers with a summary.
  laptop.receive("phone", { kind: "hello", digest: phone.digest() });
  const summary = fromLaptop.find((message): message is Summary => message.kind === "summary");
  if (summary === undefined) throw new Error("the laptop did not send a summary");
  return { phone, laptop, milk, eggs, tag, summary };
}

describe("what a Peer learns from a summary of groups that match its own", () => {
  it("is set up so that the lists differ, and only in a group that does not hold the removal", () => {
    const { phone, milk, eggs, summary } = phoneAndLaptopThatDifferOnlyInEggs();
    expect(summary.digest).not.toBe(phone.digest());
    const apart = differingBuckets(bucketDigests(phone.state, summary.count), summary.digests);
    expect(apart).toEqual([bucketOf(eggs, summary.count)]);
    expect(apart).not.toContain(bucketOf(milk, summary.count));
  });

  it("learns that the sender holds a removal in a group that matches", () => {
    const { phone, tag, summary } = phoneAndLaptopThatDifferOnlyInEggs();
    expect(phone.holdersOfRemoval(tag)).toEqual([]);
    phone.receive("laptop", summary);
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });

  it("can then forget the removal for a roster that the sender is on, although the lists differ", () => {
    const { phone, tag, summary } = phoneAndLaptopThatDifferOnlyInEggs();
    expect(phone.clearable(["laptop"])).toEqual([]);
    phone.receive("laptop", summary);
    expect(phone.clearable(["laptop"])).toEqual([tag]);
  });

  it("learns nothing from a group that differs, even where the sender does hold the removal", () => {
    const { phone, laptop, milk, tag, summary: before } = phoneAndLaptopThatDifferOnlyInEggs();
    expect(before.count).toBe(8);
    // The laptop brings milk back: the item's group now holds another add, so it no longer matches the phone's.
    const sent: SyncMessage[] = [];
    const again = new Peer("laptop", new HybridClock("laptop", () => 1_000), (_to, message) => sent.push(message), ONE_ITEM_AT_MOST);
    again.state = laptop.state;
    again.restore(milk);
    expect(again.state.items.removed.has(tag)).toBe(true);
    again.receive("phone", { kind: "hello", digest: phone.digest() });
    const summary = sent.find((message): message is Summary => message.kind === "summary") as Summary;
    expect(differingBuckets(bucketDigests(phone.state, summary.count), summary.digests)).toContain(bucketOf(milk, summary.count));

    phone.receive("laptop", summary);
    expect(phone.holdersOfRemoval(tag)).toEqual([]);
  });

  it("learns nothing when every group matches but the fingerprints as wholes do not", () => {
    // That is a clash of fingerprints, or something no group holds, not an agreement.
    const { phone, tag, summary } = phoneAndLaptopThatDifferOnlyInEggs();
    phone.receive("laptop", { ...summary, digests: bucketDigests(phone.state, summary.count) });
    expect(phone.holdersOfRemoval(tag)).toEqual([]);
  });

  it("keeps what it learned, so a later summary from a device that has forgotten the removal takes nothing back", () => {
    const { phone, tag, summary } = phoneAndLaptopThatDifferOnlyInEggs();
    phone.receive("laptop", summary);
    phone.receive("laptop", { kind: "summary", digest: "0".repeat(14), count: 8, digests: "0".repeat(8 * 14) });
    expect(phone.holdersOfRemoval(tag)).toEqual(["laptop"]);
  });
});
