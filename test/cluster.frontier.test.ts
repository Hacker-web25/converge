import { describe, expect, it } from "vitest";
import { Cluster, MemoryStore, loadChecklist, type Hlc, type Store } from "../src/index";
import { frontierOf, sameFrontier } from "../src/frontier";
import { compareHlc } from "../src/hlc";
import { mulberry32 } from "./helpers/prng";

/** Two in-memory copies for every device, kept so a test can look inside. */
function memoryStorage() {
  const byDevice = new Map<string, MemoryStore[]>();
  return {
    byDevice,
    storage: (id: string): Store[] => {
      const copies = [new MemoryStore(), new MemoryStore()];
      byDevice.set(id, copies);
      return copies;
    },
  };
}

describe("a Cluster whose devices save", () => {
  it("keeps the saved frontier of every device equal to the one it holds, through edits and sync", () => {
    const { byDevice, storage } = memoryStorage();
    const cluster = new Cluster(["a", "b", "c"], mulberry32(5), { storage, gossipEvery: 20 });
    cluster.peer("a").add("milk");
    cluster.peer("b").add("eggs");
    cluster.peer("c").add("bread");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    for (const id of ["a", "b", "c"]) {
      const saved = loadChecklist(byDevice.get(id)!);
      expect(saved.versions).toEqual([2, 2]);
      expect(sameFrontier(saved.frontier, cluster.peer(id).frontier), id).toBe(true);
    }
  });

  it("keeps a device's own newest stamp in the saved frontier after another device's edit replaced it", () => {
    const { byDevice, storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(6), { storage, gossipEvery: 20 });
    const a = cluster.peer("a");
    const milk = a.add("milk");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    a.setText(milk, "oat milk");
    const written = a.frontier.get("a") as Hlc;
    // The edit on b comes after, because b has not heard of a's yet, but its clock is later.
    cluster.run(500);
    cluster.peer("b").setText(milk, "soy milk");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    expect(a.items()[0]?.text).toBe("soy milk");
    expect(compareHlc(frontierOf(a.state).get("a") as Hlc, written)).toBeLessThan(0);
    expect(a.frontier.get("a")).toEqual(written);
    expect(loadChecklist(byDevice.get("a")!).frontier.get("a")).toEqual(written);
  });

  it("starts a restarted device from the frontier it saved, not the checklist's", () => {
    const { storage } = memoryStorage();
    const cluster = new Cluster(["a", "b"], mulberry32(7), { storage, gossipEvery: 20 });
    const a = cluster.peer("a");
    const milk = a.add("milk");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    a.setText(milk, "oat milk");
    cluster.run(500);
    cluster.peer("b").setText(milk, "soy milk");
    expect(cluster.runUntilConverged(5_000)).toBeDefined();
    const before = a.frontier;
    const restarted = cluster.restart("a", -60_000);
    expect(sameFrontier(restarted.frontier, before)).toBe(true);
    expect(compareHlc(frontierOf(restarted.state).get("a") as Hlc, before.get("a") as Hlc)).toBeLessThan(0);
  });

  it("never lets a restarted device's frontier fall behind what it held, over 40 runs with restarts", () => {
    for (let seed = 0; seed < 40; seed++) {
      const random = mulberry32(seed);
      const { storage } = memoryStorage();
      const ids = ["a", "b", "c"];
      const cluster = new Cluster(ids, random, { storage, gossipEvery: 30, dropRate: 0.2, duplicateRate: 0.2, minDelay: 1, maxDelay: 80 });
      for (let step = 0; step < 30; step++) {
        const id = ids[Math.floor(random() * ids.length)] as string;
        const peer = cluster.peer(id);
        const visible = peer.items();
        if (visible.length === 0 || random() < 0.4) peer.add(`item ${step}`);
        else peer.setText(visible[Math.floor(random() * visible.length)]!.id, `edit ${step}`);
        cluster.run(40);
        if (random() < 0.15) {
          const target = ids[Math.floor(random() * ids.length)] as string;
          const held = cluster.peer(target).frontier;
          const revived = cluster.restart(target, Math.floor(random() * 120_000) - 60_000);
          for (const [node, stamp] of held) {
            expect(compareHlc(revived.frontier.get(node) as Hlc, stamp), `seed ${seed}, step ${step}`).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });
});
