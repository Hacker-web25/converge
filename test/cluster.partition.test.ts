import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const LIMIT_MS = 60_000;

/** A cluster where a, b, c and d all start with the same single item. */
function sharedStart(seed: number, options = {}) {
  const cluster = new Cluster(["a", "b", "c", "d"], mulberry32(seed), {
    gossipEvery: 50,
    maxDelay: 30,
    ...options,
  });
  const id = cluster.peer("a").add("milk");
  if (cluster.runUntilConverged(LIMIT_MS) === undefined) throw new Error("setup did not converge");
  return { cluster, id };
}

describe("partitions and healing", () => {
  it("keeps both sides' new items after the partition heals", () => {
    const { cluster } = sharedStart(1);
    cluster.network.partition([["a", "b"], ["c", "d"]]);
    cluster.peer("a").add("eggs");
    cluster.peer("d").add("bread");
    cluster.run(2_000);
    // Each side has converged on its own, but the two sides disagree.
    expect(cluster.peer("a").digest()).toBe(cluster.peer("b").digest());
    expect(cluster.peer("c").digest()).toBe(cluster.peer("d").digest());
    expect(cluster.converged()).toBe(false);
    expect(cluster.peer("b").items().map((item) => item.text).sort()).toEqual(["eggs", "milk"]);
    expect(cluster.peer("c").items().map((item) => item.text).sort()).toEqual(["bread", "milk"]);

    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    for (const peer of cluster.peers) {
      expect(peer.items().map((item) => item.text).sort()).toEqual(["bread", "eggs", "milk"]);
    }
  });

  it("keeps a text edit on one side and a tick on the other", () => {
    const { cluster, id } = sharedStart(2);
    cluster.network.partition([["a", "b"], ["c", "d"]]);
    cluster.peer("a").setText(id, "oat milk");
    cluster.peer("c").setDone(id, true);
    cluster.run(1_000);
    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    for (const peer of cluster.peers) {
      expect(peer.items()).toEqual([{ id, text: "oat milk", done: true }]);
    }
  });

  it("picks one winner everywhere when both sides edit the same text", () => {
    const { cluster, id } = sharedStart(3);
    cluster.network.partition([["a", "b"], ["c", "d"]]);
    cluster.peer("a").setText(id, "from the left");
    cluster.peer("d").setText(id, "from the right");
    cluster.run(1_000);
    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    const winners = new Set(cluster.peers.map((peer) => peer.items()[0]?.text));
    expect(winners.size).toBe(1);
    expect(["from the left", "from the right"]).toContain([...winners][0]);
  });

  it("removes an item everywhere when one side removes it and the other edits it", () => {
    const { cluster, id } = sharedStart(4);
    cluster.network.partition([["a", "b"], ["c", "d"]]);
    cluster.peer("a").remove(id);
    cluster.peer("c").setText(id, "oat milk");
    cluster.run(1_000);
    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    for (const peer of cluster.peers) expect(peer.items()).toEqual([]);
    // The edit was not lost: restoring the item brings it back.
    cluster.peer("b").restore(id);
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    for (const peer of cluster.peers) {
      expect(peer.items()).toEqual([{ id, text: "oat milk", done: false }]);
    }
  });

  it("keeps an item that one side restores while the other removes it", () => {
    const { cluster, id } = sharedStart(5);
    cluster.peer("a").remove(id);
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    cluster.network.partition([["a", "b"], ["c", "d"]]);
    cluster.peer("a").restore(id);
    cluster.peer("c").remove(id);
    cluster.run(1_000);
    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    for (const peer of cluster.peers) expect(peer.items().map((item) => item.text)).toEqual(["milk"]);
  });

  it("copes with every device cut off from every other", () => {
    const { cluster } = sharedStart(6);
    cluster.network.partition([["a"], ["b"], ["c"], ["d"]]);
    for (const peer of cluster.peers) peer.add(`from ${peer.id}`);
    cluster.run(2_000);
    expect(new Set(cluster.peers.map((peer) => peer.digest())).size).toBe(4);
    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    expect(cluster.peer("b").items().map((item) => item.text).sort()).toEqual([
      "from a",
      "from b",
      "from c",
      "from d",
      "milk",
    ]);
  });

  it("brings in a device that was cut off for a long time", () => {
    const { cluster } = sharedStart(7);
    cluster.network.partition([["d"], ["a", "b", "c"]]);
    for (let i = 0; i < 10; i++) {
      cluster.peer("a").add(`item ${i}`);
      cluster.run(500);
    }
    expect(cluster.peer("d").items()).toHaveLength(1);
    cluster.network.heal();
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    expect(cluster.peer("d").items()).toHaveLength(11);
  });

  it("converges after a link that keeps flapping, with edits throughout, over 30 seeds", () => {
    for (let seed = 0; seed < 30; seed++) {
      const { cluster } = sharedStart(seed, { dropRate: 0.2, duplicateRate: 0.2 });
      const random = mulberry32(seed + 5_000);
      for (let round = 0; round < 12; round++) {
        if (round % 2 === 0) {
          const left = pick(random, [["a"], ["a", "b"], ["a", "b", "c"]]);
          cluster.network.partition([left, ["a", "b", "c", "d"].filter((id) => !left.includes(id))]);
        } else {
          cluster.network.heal();
        }
        const editor = pick(random, cluster.peers);
        editor.add(`round ${round}`);
        cluster.run(100 + randomInt(random, 400));
      }
      cluster.network.heal();
      expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}`).toBeDefined();
      const texts = cluster.peer("a").items().map((item) => item.text);
      expect(texts, `seed ${seed}`).toHaveLength(13);
    }
  });
});
