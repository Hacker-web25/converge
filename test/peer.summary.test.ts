import { describe, expect, it } from "vitest";
import { MIN_BUCKETS, bucketCount, bucketDigests, bucketOf, differingBuckets, itemsInBuckets } from "../src/buckets";
import { itemCount } from "../src/bundles";
import { HybridClock, Peer, type ChecklistState, type SyncMessage } from "../src/index";
import { digestOf } from "../src/digest";
import { WHOLE_STATE_UP_TO } from "../src/peer";
import { listOf } from "./helpers/lists";
import { linkedPeers } from "./helpers/peers";

type Slice = Extract<SyncMessage, { kind: "slice" }>;
type Summary = Extract<SyncMessage, { kind: "summary" }>;

/** The summary a device holding `state` would send, sorting its items into `count` groups. */
function summaryOf(state: ChecklistState, count = bucketCount(itemCount(state))): Summary {
  return { kind: "summary", digest: digestOf(state), count, digests: bucketDigests(state, count) };
}

/** A peer that records what it sends. */
function recordingPeer(id: string, options = {}, wall = 1_000) {
  const sent: SyncMessage[] = [];
  const peer = new Peer(id, new HybridClock(id, () => wall), (_to, message) => sent.push(message), options);
  return { peer, sent };
}

describe("answering a hello when the list is long", () => {
  it("sends a whole checklist up to the limit, and a summary above it", () => {
    for (const [items, kind] of [[WHOLE_STATE_UP_TO, "state"], [WHOLE_STATE_UP_TO + 1, "summary"]] as const) {
      const laptop = recordingPeer("laptop");
      laptop.peer.state = listOf(items, "laptop").state;
      laptop.peer.receive("phone", { kind: "hello", digest: "0".repeat(14) });
      expect(laptop.sent.map((m) => m.kind), `${items} items`).toEqual([kind]);
    }
  });

  it("goes by the limit it was given", () => {
    const laptop = recordingPeer("laptop", { wholeStateUpTo: 3 });
    laptop.peer.state = listOf(4, "laptop").state;
    laptop.peer.receive("phone", { kind: "hello", digest: "0".repeat(14) });
    expect(laptop.sent.map((m) => m.kind)).toEqual(["summary"]);

    const other = recordingPeer("laptop", { wholeStateUpTo: 4 });
    other.peer.state = listOf(4, "laptop").state;
    other.peer.receive("phone", { kind: "hello", digest: "0".repeat(14) });
    expect(other.sent.map((m) => m.kind)).toEqual(["state"]);
  });

  it("sends a summary even for a short list when the limit is 0, but not for an empty one", () => {
    const laptop = recordingPeer("laptop", { wholeStateUpTo: 0 });
    laptop.peer.add("milk");
    laptop.peer.receive("phone", { kind: "hello", digest: "0".repeat(14) });
    expect(laptop.sent.map((m) => m.kind)).toEqual(["summary"]);

    const empty = recordingPeer("laptop", { wholeStateUpTo: 0 });
    empty.peer.receive("phone", { kind: "hello", digest: "0".repeat(14) });
    expect(empty.sent.map((m) => m.kind)).toEqual(["state"]);
  });

  it("sends the fingerprints of its groups, for as many groups as suit the size of its list", () => {
    const laptop = recordingPeer("laptop");
    const { state } = listOf(300, "laptop");
    laptop.peer.state = state;
    laptop.peer.receive("phone", { kind: "hello", digest: "0".repeat(14) });
    const summary = laptop.sent[0] as Summary;
    expect(summary.count).toBe(bucketCount(300));
    expect(summary.digests).toBe(bucketDigests(state, summary.count));
  });

  it("sends nothing when the greeting carries the same digest, however long the list", () => {
    const laptop = recordingPeer("laptop");
    laptop.peer.state = listOf(300, "laptop").state;
    laptop.peer.receive("phone", { kind: "hello", digest: laptop.peer.digest() });
    expect(laptop.sent).toEqual([]);
  });

  it("refuses a limit that is not a whole number, 0 or more", () => {
    for (const bad of [-1, 1.5, Number.NaN]) {
      expect(() => new Peer("a", new HybridClock("a", () => 1), () => {}, { wholeStateUpTo: bad }), String(bad)).toThrow(RangeError);
    }
  });
});

describe("answering a summary", () => {
  it("answers with its items from the groups that differ, and names the groups", () => {
    const base = listOf(200, "laptop").state;
    const laptop = recordingPeer("laptop");
    laptop.peer.state = base;
    const phone = recordingPeer("phone", {}, 5_000);
    phone.peer.state = base;
    const edited = phone.peer.state.fields.keys().next().value as string;
    phone.peer.setText(edited, "edited on the phone");
    laptop.peer.receive("phone", { kind: "hello", digest: phone.peer.digest() });
    const summary = laptop.sent[0] as Summary;
    phone.peer.receive("laptop", summary);
    const slice = phone.sent[0] as Slice;
    expect(slice.kind).toBe("slice");
    expect(slice.count).toBe(summary.count);
    expect(slice.buckets).toEqual([bucketOf(edited, summary.count)]);
    expect(slice.state.fields.has(edited)).toBe(true);
    expect(itemCount(slice.state)).toBeLessThan(40);
  });

  it("names every group where its fingerprint is not the other's, and only those", () => {
    const laptop = recordingPeer("laptop");
    const phone = recordingPeer("phone");
    laptop.peer.state = listOf(200, "laptop").state;
    phone.peer.state = listOf(200, "phone").state;
    const count = bucketCount(200);
    phone.peer.receive("laptop", summaryOf(laptop.peer.state, count));
    const slice = phone.sent[0] as Slice;
    expect(slice.buckets).toEqual(differingBuckets(bucketDigests(phone.peer.state, count), bucketDigests(laptop.peer.state, count)));
    expect(slice.state.fields.size).toBe(itemCount(itemsInBuckets(phone.peer.state, count, slice.buckets)));
  });

  it("sends its whole checklist when every group is the same but the checklists are not", () => {
    // A removal whose add is nowhere in the checklist cannot be made by any edit and is refused
    // when a copy is read, but it is something no item owns, so no group's fingerprint shows it.
    const phone = recordingPeer("phone");
    const { state } = listOf(200, "laptop");
    const odd = { ...state, items: { adds: state.items.adds, removed: new Set(["1:1:ghost"]) } };
    phone.peer.state = odd;
    const count = bucketCount(200);
    expect(bucketDigests(odd, count)).toBe(bucketDigests(state, count));
    phone.peer.receive("laptop", summaryOf(state, count));
    expect(phone.sent).toEqual([{ kind: "state", state: odd, reply: true }]);
  });

  it("does not answer a summary of the same checklist, such as one that was overtaken or sent twice", () => {
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(200, "laptop").state;
    phone.peer.receive("laptop", summaryOf(phone.peer.state));
    expect(phone.sent).toEqual([]);
  });

  it("works with the number of groups the sender chose, not its own", () => {
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(10, "phone").state;
    const other = listOf(10, "laptop").state;
    for (const count of [8, 16, 100]) {
      phone.sent.length = 0;
      phone.peer.receive("laptop", summaryOf(other, count));
      expect((phone.sent[0] as Slice).count).toBe(count);
    }
  });

  it("does not answer a summary that does not make sense, and does not change", () => {
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(10, "phone").state;
    const before = phone.peer.digest();
    const good = bucketDigests(listOf(10, "laptop").state, 8);
    const bad: [number, string][] = [[0, ""], [-8, good], [1.5, good], [8, good.slice(1)], [8, good + "0"], [MIN_BUCKETS * 1000, good]];
    for (const [count, digests] of bad) phone.peer.receive("laptop", { ...summaryOf(listOf(10, "laptop").state), count, digests });
    expect(phone.sent).toEqual([]);
    expect(phone.peer.digest()).toBe(before);
  });

  it("never changes its own checklist", () => {
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(100, "phone").state;
    const before = phone.peer.state;
    phone.peer.receive("laptop", summaryOf(listOf(100, "laptop").state, 8));
    expect(phone.peer.state).toBe(before);
  });
});

describe("answering a slice", () => {
  it("merges what the sender's slice holds", () => {
    const laptop = recordingPeer("laptop");
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(100, "phone").state;
    const count = bucketCount(100);
    const everything = [...Array(count).keys()];
    laptop.peer.receive("phone", { kind: "slice", count, buckets: everything, state: phone.peer.state });
    expect(laptop.peer.digest()).toBe(phone.peer.digest());
  });

  it("answers with its own items from those groups that the sender lacks, and nothing it was just sent", () => {
    const laptop = recordingPeer("laptop", {}, 5_000);
    const phone = recordingPeer("phone");
    const base = listOf(100, "base").state;
    laptop.peer.state = base;
    phone.peer.state = base;
    const id = [...base.fields.keys()][10] as string;
    laptop.peer.setText(id, "newer on the laptop");
    const count = bucketCount(100);
    const bucket = bucketOf(id, count);
    laptop.peer.receive("phone", { kind: "slice", count, buckets: [bucket], state: itemsInBuckets(phone.peer.state, count, [bucket]) });
    const answer = laptop.sent[0] as Extract<SyncMessage, { kind: "state" }>;
    expect(answer).toMatchObject({ kind: "state", reply: false });
    expect([...answer.state.fields.keys()]).toEqual([id]);
  });

  it("does not answer when the sender already holds everything this device has in those groups", () => {
    const laptop = recordingPeer("laptop");
    const phone = recordingPeer("phone");
    phone.peer.state = listOf(100, "phone").state;
    const count = bucketCount(100);
    const everything = [...Array(count).keys()];
    laptop.peer.receive("phone", { kind: "slice", count, buckets: everything, state: phone.peer.state });
    expect(laptop.sent).toEqual([]);
  });

  it("leaves out its items from groups the sender did not name", () => {
    const laptop = recordingPeer("laptop");
    laptop.peer.state = listOf(100, "laptop").state;
    const phone = recordingPeer("phone");
    laptop.peer.receive("phone", { kind: "slice", count: 8, buckets: [3], state: phone.peer.state });
    const answer = laptop.sent[0] as Extract<SyncMessage, { kind: "state" }>;
    expect(answer.state.fields.size).toBeGreaterThan(0);
    for (const id of answer.state.fields.keys()) expect(bucketOf(id, 8)).toBe(3);
  });

  it("merges the items even when the number of groups is nonsense, and sends nothing back", () => {
    const laptop = recordingPeer("laptop");
    laptop.peer.state = listOf(100, "laptop").state;
    const phone = recordingPeer("phone");
    phone.peer.add("milk");
    laptop.peer.receive("phone", { kind: "slice", count: 0, buckets: [0], state: phone.peer.state });
    expect(laptop.peer.items().map((item) => item.text)).toContain("milk");
    expect(laptop.sent).toEqual([]);
  });
});

describe("two long lists that differ in a few places", () => {
  it("come into step, with each side sending a summary and a slice and then what the other lacks", () => {
    const { get, pump, kinds } = linkedPeers(["phone", "laptop"], { wholeStateUpTo: 10 });
    const base = listOf(300, "base").state;
    get("phone").state = base;
    get("laptop").state = base;
    const ids = [...base.fields.keys()];
    get("phone").setText(ids[7] as string, "phone edit");
    get("laptop").setDone(ids[200] as string, true);
    get("laptop").add("only on the laptop");
    get("phone").hello("laptop");
    pump();
    expect(get("phone").digest()).toBe(get("laptop").digest());
    expect(kinds()).toEqual(["hello", "summary", "slice", "state"]);
  });

  it("come into step when one of them has nothing", () => {
    const { get, pump } = linkedPeers(["phone", "laptop"], { wholeStateUpTo: 10 });
    get("laptop").state = listOf(300, "laptop").state;
    get("phone").hello("laptop");
    pump();
    expect(get("phone").digest()).toBe(get("laptop").digest());
    expect(get("phone").items()).toHaveLength(300);
  });

  it("come into step when every item differs", () => {
    const { get, pump } = linkedPeers(["phone", "laptop"], { wholeStateUpTo: 10 });
    get("laptop").state = listOf(150, "laptop").state;
    get("phone").state = listOf(150, "phone").state;
    get("laptop").hello("phone");
    pump();
    expect(get("phone").digest()).toBe(get("laptop").digest());
    expect(get("phone").items()).toHaveLength(300);
  });

  it("send far fewer characters than sending the whole list", () => {
    const { get, pump, characters } = linkedPeers(["phone", "laptop"], { wholeStateUpTo: 10 });
    const base = listOf(2_000, "base").state;
    get("phone").state = base;
    get("laptop").state = base;
    get("laptop").add("one new item");
    get("phone").hello("laptop");
    pump();
    expect(get("phone").digest()).toBe(get("laptop").digest());
    const whole = JSON.stringify([...get("laptop").state.fields]).length;
    expect(characters()).toBeLessThan(whole / 10);
  });
});
