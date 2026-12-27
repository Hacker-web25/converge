import { describe, expect, it } from "vitest";
import { bucketCount, itemsInBuckets } from "../src/buckets";
import { listItems, type ChecklistState } from "../src/checklist";
import { HybridClock } from "../src/clock";
import { digestOf } from "../src/digest";
import { Peer, type Refusal, type SyncMessage } from "../src/peer";

const NOW = 1_000_000;
const HOUR = 3_600_000;

interface Sent {
  readonly to: string;
  readonly message: SyncMessage;
}

/** A device whose wall clock is at `wall` and which refuses stamps more than `maxDrift` ahead of it. */
function device(id: string, wall: number, maxDrift = 60_000) {
  const saves: ChecklistState[] = [];
  const sent: Sent[] = [];
  const refusals: Refusal[] = [];
  const clock = new HybridClock(id, () => wall, { maxDrift });
  const peer = new Peer(id, clock, (to, message) => sent.push({ to, message }), {
    onChange: (state) => saves.push(state),
    onRefuse: (refusal) => refusals.push(refusal),
  });
  return { peer, clock, saves, sent, refusals };
}

function stateMessage(source: Peer, reply = true): SyncMessage {
  return { kind: "state", state: source.state, reply };
}

function sliceMessage(source: Peer): SyncMessage {
  const count = bucketCount(source.items().length);
  const buckets = Array.from({ length: count }, (_, bucket) => bucket);
  return { kind: "slice", count, buckets, state: itemsInBuckets(source.state, count, buckets) };
}

describe("Peer refusing a checklist stamped too far ahead", () => {
  it("does not merge a state whose stamps are an hour ahead", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.add("eggs");
    const before = digestOf(home.peer.state);
    home.saves.length = 0;
    home.peer.receive("ahead", stateMessage(ahead.peer));
    expect(digestOf(home.peer.state)).toBe(before);
    expect(home.peer.items().map((item) => item.text)).toEqual(["eggs"]);
    expect(home.saves).toHaveLength(0);
  });

  it("does not merge a slice whose stamps are an hour ahead", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    const before = digestOf(home.peer.state);
    home.peer.receive("ahead", sliceMessage(ahead.peer));
    expect(digestOf(home.peer.state)).toBe(before);
    expect(home.saves).toHaveLength(0);
    expect(home.refusals).toHaveLength(1);
  });

  it("tells the sender it was refused and, when it asked, sends back what it holds that the sender lacks", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.add("eggs");
    home.peer.receive("ahead", stateMessage(ahead.peer, true));
    expect(home.sent.map((sent) => sent.message.kind)).toEqual(["refused", "state"]);
    const answer = home.sent[1]!;
    expect(answer.to).toBe("ahead");
    if (answer.message.kind !== "state") throw new Error("not a state");
    expect(answer.message.reply).toBe(false);
    expect(listItems(answer.message.state).map((item) => item.text)).toEqual(["eggs"]);
  });

  it("sends back nothing that came from the refused state", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.add("eggs");
    home.peer.receive("ahead", stateMessage(ahead.peer, true));
    const states = home.sent.flatMap((sent) => (sent.message.kind === "state" ? [sent.message.state] : []));
    for (const state of states) expect(listItems(state).map((item) => item.text)).not.toContain("milk");
    expect(home.peer.items().map((item) => item.text)).toEqual(["eggs"]);
  });

  it("only tells the sender it was refused when the sender did not ask for an answer", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.add("eggs");
    home.peer.receive("ahead", stateMessage(ahead.peer, false));
    expect(home.sent.map((sent) => sent.message.kind)).toEqual(["refused"]);
  });

  it("sends nothing but the refusal when it holds nothing the sender lacks", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.receive("ahead", stateMessage(ahead.peer, true));
    expect(home.sent.map((sent) => sent.message.kind)).toEqual(["refused"]);
  });

  it("answers a refused slice with its items from the same groups", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.add("eggs");
    home.peer.receive("ahead", sliceMessage(ahead.peer));
    expect(home.sent.map((sent) => sent.message.kind)).toEqual(["refused", "state"]);
    const answer = home.sent[1]!.message;
    if (answer.kind !== "state") throw new Error("not a state");
    expect(answer.reply).toBe(false);
    expect(listItems(answer.state).map((item) => item.text)).toEqual(["eggs"]);
    expect(home.peer.items().map((item) => item.text)).toEqual(["eggs"]);
  });

  it("leaves its clock where it was", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    home.peer.add("eggs");
    const before = home.clock.current();
    home.peer.receive("ahead", stateMessage(ahead.peer));
    expect(home.clock.current()).toEqual(before);
    home.peer.add("bread");
    expect(home.clock.current().wall).toBe(NOW);
  });

  it("tells whoever is listening who sent it, how far ahead it was and what the limit was", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW, 60_000);
    home.peer.receive("ahead", stateMessage(ahead.peer));
    expect(home.refusals).toEqual([{ from: "ahead", aheadBy: HOUR, limit: 60_000 }]);
  });

  it("measures the stamp that is furthest ahead, not the first one", () => {
    const ahead = device("ahead", NOW);
    ahead.peer.add("milk");
    const ahead2 = device("ahead", NOW + 10 * HOUR);
    ahead2.peer.add("later");
    const merged: ChecklistState = (() => {
      const home = device("tmp", NOW, Infinity);
      home.peer.receive("x", stateMessage(ahead.peer, false));
      home.peer.receive("x", stateMessage(ahead2.peer, false));
      return home.peer.state;
    })();
    const home = device("home", NOW, 60_000);
    home.peer.receive("ahead", { kind: "state", state: merged, reply: false });
    expect(home.refusals[0]?.aheadBy).toBe(10 * HOUR);
  });

  it("refuses again each time the same message arrives, and reports each time", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW);
    for (let round = 0; round < 3; round += 1) home.peer.receive("ahead", stateMessage(ahead.peer));
    expect(home.refusals).toHaveLength(3);
    expect(home.peer.items()).toEqual([]);
  });

  it("goes on taking messages that are within the limit", () => {
    const ahead = device("ahead", NOW + HOUR);
    ahead.peer.add("milk");
    const fine = device("fine", NOW + 30_000);
    fine.peer.add("bread");
    const home = device("home", NOW);
    home.peer.receive("ahead", stateMessage(ahead.peer));
    home.peer.receive("fine", stateMessage(fine.peer, false));
    expect(home.peer.items().map((item) => item.text)).toEqual(["bread"]);
    expect(home.refusals).toHaveLength(1);
  });

  it("takes a message that is exactly at the limit", () => {
    const edge = device("edge", NOW + 60_000);
    edge.peer.add("milk");
    const home = device("home", NOW, 60_000);
    home.peer.receive("edge", stateMessage(edge.peer, false));
    expect(home.peer.items().map((item) => item.text)).toEqual(["milk"]);
    expect(home.refusals).toEqual([]);
  });

  it("takes a message stamped far in the past", () => {
    const old = device("old", NOW - 100 * HOUR);
    old.peer.add("milk");
    const home = device("home", NOW);
    home.peer.receive("old", stateMessage(old.peer, false));
    expect(home.peer.items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("does not look at a hello or a summary, which carry no stamps", () => {
    const home = device("home", NOW);
    home.peer.add("eggs");
    home.peer.receive("ahead", { kind: "hello", digest: "0".repeat(14) });
    expect(home.refusals).toEqual([]);
    expect(home.sent).toHaveLength(1);
  });

  it("refuses nothing when its clock has no limit", () => {
    const ahead = device("ahead", NOW + 400 * 24 * HOUR);
    ahead.peer.add("milk");
    const home = device("home", NOW, Infinity);
    home.peer.receive("ahead", stateMessage(ahead.peer, false));
    expect(home.peer.items().map((item) => item.text)).toEqual(["milk"]);
    expect(home.refusals).toEqual([]);
  });

  it("passes on any other error from merging", () => {
    const home = device("home", NOW);
    const broken = { kind: "state", state: null, reply: false } as unknown as SyncMessage;
    expect(() => home.peer.receive("x", broken)).toThrow();
    expect(home.refusals).toEqual([]);
  });
});
