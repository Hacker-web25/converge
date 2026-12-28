import { describe, expect, it } from "vitest";
import { Cluster, MemoryStore, type Store } from "../src/index";
import { dominates, frontierOf } from "../src/frontier";
import { mulberry32 } from "./helpers/prng";

const storage = (): Store[] => [new MemoryStore(), new MemoryStore()];

type Edit = (cluster: Cluster, random: () => number, ids: readonly string[], step: number) => void;

/** One random edit of one random device: add, change the text, tick, remove or bring back. */
const randomEdit: Edit = (cluster, random, ids, step) => {
  const peer = cluster.peer(ids[Math.floor(random() * ids.length)] as string);
  const visible = peer.items();
  const pick = () => visible[Math.floor(random() * visible.length)]!.id;
  const roll = random();
  if (visible.length === 0 || roll < 0.35) peer.add(`item ${step}`);
  else if (roll < 0.6) peer.setText(pick(), `edit ${step}`);
  else if (roll < 0.8) peer.setDone(pick(), random() < 0.5);
  else if (roll < 0.9) peer.remove(pick());
  else {
    const gone = [...peer.state.items.removed].length > 0 ? pick() : undefined;
    if (gone) peer.restore(gone);
  }
};

/** What every view in the cluster says must be true: no device is seen holding anything it does not. */
function expectSound(cluster: Cluster, ids: readonly string[], where: string): void {
  for (const viewer of ids) {
    for (const device of ids) {
      if (viewer === device) continue;
      const seen = cluster.peer(viewer).seenBy(device);
      expect(dominates(cluster.peer(device).frontier, seen), `${where}: ${viewer}'s view of ${device}`).toBe(true);
    }
  }
}

describe("what the devices of a Cluster know of each other", () => {
  it("is never more than the other device holds, with lost and doubled messages, partitions and restarts", () => {
    for (let seed = 0; seed < 60; seed++) {
      const random = mulberry32(seed);
      const ids = ["a", "b", "c", "d"];
      const cluster = new Cluster(ids, random, {
        storage,
        gossipEvery: 30,
        dropRate: 0.2,
        duplicateRate: 0.2,
        minDelay: 1,
        maxDelay: 80,
        peer: { wholeStateUpTo: 6, pieceSize: 4 },
      });
      for (let step = 0; step < 40; step++) {
        randomEdit(cluster, random, ids, step);
        if (step === 10) cluster.network.partition([["a", "b"], ["c", "d"]]);
        if (step === 25) cluster.network.heal();
        cluster.run(40);
        if (random() < 0.12) cluster.restart(ids[Math.floor(random() * ids.length)] as string, Math.floor(random() * 120_000) - 60_000);
        expectSound(cluster, ids, `seed ${seed}, step ${step}`);
      }
    }
  });

  it("only grows, until the device that keeps it is restarted", () => {
    for (let seed = 0; seed < 30; seed++) {
      const random = mulberry32(1_000 + seed);
      const ids = ["a", "b", "c"];
      const cluster = new Cluster(ids, random, { storage, gossipEvery: 30, dropRate: 0.1, minDelay: 1, maxDelay: 60 });
      const last = new Map<string, ReturnType<Cluster["peer"]>["frontier"]>();
      for (let step = 0; step < 40; step++) {
        randomEdit(cluster, random, ids, step);
        cluster.run(40);
        for (const viewer of ids) {
          for (const device of ids) {
            if (viewer === device) continue;
            const key = `${viewer}>${device}`;
            const seen = cluster.peer(viewer).seenBy(device);
            const before = last.get(key);
            if (before) expect(dominates(seen, before), `seed ${seed}, step ${step}, ${key}`).toBe(true);
            last.set(key, seen);
          }
        }
      }
    }
  });
});

describe("what the devices of a Cluster come to know once they have settled", () => {
  /** Every device greets every other, and the network runs: a round of everyone saying what it holds. */
  function greetAll(cluster: Cluster, ids: readonly string[]): void {
    for (const from of ids) for (const to of ids) if (from !== to) cluster.peer(from).hello(to);
    cluster.run(400);
  }

  it("is that every other device holds all of it, after each has greeted each, when nothing is lost", () => {
    for (let seed = 0; seed < 20; seed++) {
      const random = mulberry32(2_000 + seed);
      const ids = ["a", "b", "c", "d"];
      const cluster = new Cluster(ids, random, { storage, gossipEvery: 30, minDelay: 1, maxDelay: 40 });
      for (let step = 0; step < 30; step++) {
        randomEdit(cluster, random, ids, step);
        cluster.run(30);
      }
      expect(cluster.runUntilConverged(30_000), `seed ${seed}`).toBeDefined();
      greetAll(cluster, ids);
      for (const id of ids) {
        const peer = cluster.peer(id);
        expect(peer.behind(), `seed ${seed}, ${id}`).toEqual([]);
        for (const other of ids) {
          if (other === id) continue;
          // At least all of it: a device can also have been seen holding a stamp that a newer write has since replaced.
          expect(dominates(peer.seenBy(other), frontierOf(peer.state)), `seed ${seed}, ${id} of ${other}`).toBe(true);
        }
      }
    }
  });

  it("is the same when messages are lost and doubled, given a few rounds of greeting", () => {
    for (let seed = 0; seed < 20; seed++) {
      const random = mulberry32(3_000 + seed);
      const ids = ["a", "b", "c"];
      const cluster = new Cluster(ids, random, { storage, gossipEvery: 30, dropRate: 0.25, duplicateRate: 0.25, minDelay: 1, maxDelay: 60 });
      for (let step = 0; step < 30; step++) {
        randomEdit(cluster, random, ids, step);
        cluster.run(30);
      }
      expect(cluster.runUntilConverged(60_000), `seed ${seed}`).toBeDefined();
      let rounds = 0;
      while (ids.some((id) => cluster.peer(id).behind().length > 0) && rounds < 40) {
        greetAll(cluster, ids);
        rounds++;
      }
      expect(rounds, `seed ${seed}`).toBeLessThan(40);
      expectSound(cluster, ids, `seed ${seed}`);
    }
  });

  it("is not known for a device that has been restarted, until it speaks again", () => {
    const random = mulberry32(4);
    const ids = ["a", "b"];
    const cluster = new Cluster(ids, random, { storage, gossipEvery: 30 });
    cluster.peer("a").add("milk");
    cluster.peer("b").add("eggs");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    greetAll(cluster, ids);
    expect(cluster.peer("a").behind()).toEqual([]);
    const revived = cluster.restart("a");
    expect(revived.devices()).toEqual(["b"]); // its frontier names the device, which it saved
    expect(revived.seenBy("b").size).toBe(0);
    expect(revived.behind()).toEqual(["b"]);
    greetAll(cluster, ids);
    expect(revived.behind()).toEqual([]);
  });
});
