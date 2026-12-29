import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { MAX_MESSAGE_LENGTH, decodeMessage, encodeMessage } from "../src/web/wire";
import { listOf } from "./helpers/lists";
import { mulberry32, pick } from "./helpers/prng";
import { throughWire } from "./helpers/wire-cluster";

const IDS = ["a", "b", "c"];

/** Two of these tests take four to five seconds on a slow machine, against a default limit of five. */
const SLOW_TEST_MS = 60_000;

/** Some random edits on each device, so that every device differs from the others. */
function diverge(cluster: Cluster, random: () => number, edits: number): void {
  for (const id of IDS) {
    const peer = cluster.peer(id);
    for (let edit = 0; edit < edits; edit++) {
      const ids = [...peer.state.fields.keys()];
      const roll = random();
      if (roll < 0.4) peer.add(`${id} ${edit}`);
      else if (roll < 0.6) peer.setText(pick(random, ids), `${id} edit ${edit}`);
      else if (roll < 0.8) peer.setDone(pick(random, ids), true);
      else peer.remove(pick(random, ids));
    }
  }
}

function lossyCluster(seed: number, peer: { wholeStateUpTo: number; pieceSize: number }, edits: number): Cluster {
  const random = mulberry32(seed);
  const cluster = new Cluster(IDS, random, { minDelay: 1, maxDelay: 60, dropRate: 0.2, duplicateRate: 0.2, peer });
  const base = listOf(1_200, "base").state;
  for (const id of IDS) cluster.peer(id).state = base;
  diverge(cluster, random, edits);
  return cluster;
}

describe("long lists on a bad network", () => {
  it("come into step on a network that loses, repeats and reorders messages", () => {
    for (let seed = 1; seed <= 8; seed++) {
      const cluster = lossyCluster(seed, { wholeStateUpTo: 10, pieceSize: 40 }, 12);
      const stats = throughWire(cluster);
      expect(cluster.runUntilConverged(120_000), `seed ${seed}`).toBeDefined();
      expect(stats.refused).toBe(0);
    }
  }, SLOW_TEST_MS);

  it("send a small part of what whole lists would cost, when a few items differ", () => {
    let delta = 0;
    let whole = 0;
    for (let seed = 1; seed <= 4; seed++) {
      const smart = lossyCluster(seed, { wholeStateUpTo: 10, pieceSize: 250 }, 3);
      const smartStats = throughWire(smart);
      expect(smart.runUntilConverged(120_000), `delta, seed ${seed}`).toBeDefined();
      delta += smartStats.characters;

      const plain = lossyCluster(seed, { wholeStateUpTo: 1_000_000, pieceSize: 250 }, 3);
      const plainStats = throughWire(plain);
      expect(plain.runUntilConverged(120_000), `whole, seed ${seed}`).toBeDefined();
      whole += plainStats.characters;
    }
    // about a tenth when measured; the bound leaves room for a different seed or a change in grouping
    expect(delta * 6).toBeLessThan(whole);
  }, SLOW_TEST_MS);

  it("keep every message short, however long the list", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(99), { peer: { pieceSize: 100 } });
    cluster.peer("a").state = listOf(5_000, "a").state;
    cluster.peer("b").state = listOf(5_000, "b").state;
    const stats = throughWire(cluster);
    expect(cluster.runUntilConverged(60_000)).toBeDefined();
    expect(stats.refused).toBe(0);
    expect(stats.largest).toBeLessThan(MAX_MESSAGE_LENGTH / 10);
  }, SLOW_TEST_MS);
});

describe("a list too long for one message", () => {
  const count = 14_000;

  it("cannot be sent as one message: the wire format refuses it", () => {
    const text = encodeMessage({ from: "a", to: "b", message: { kind: "state", state: listOf(count, "a").state, reply: false } });
    expect(text.length).toBeGreaterThan(MAX_MESSAGE_LENGTH);
    expect(decodeMessage(text)).toEqual({ ok: false, error: "too long" });
  });

  it("is brought to an empty device in pieces, none of them too long for the wire", () => {
    const cluster = new Cluster(["a", "b"], mulberry32(5));
    cluster.peer("a").state = listOf(count, "a").state;
    const stats = throughWire(cluster);
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    expect(stats.refused).toBe(0);
    expect(stats.largest).toBeLessThan(MAX_MESSAGE_LENGTH / 10);
    expect(cluster.peer("b").items()).toHaveLength(count);
  });
});
