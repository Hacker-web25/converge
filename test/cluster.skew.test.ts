import { describe, expect, it } from "vitest";
import { Cluster, compareHlc, type Hlc } from "../src/index";
import { mulberry32, randomInt } from "./helpers/prng";

const LIMIT_MS = 120_000;
const LOSSY = { dropRate: 0.3, duplicateRate: 0.2, minDelay: 1, maxDelay: 100, gossipEvery: 50 };

function textOf(cluster: Cluster, id: string): string[] {
  return cluster.peers.map((peer) => peer.state.fields.get(id)?.text.value ?? "<missing>");
}

describe("clock skew through the whole system", () => {
  it("a later edit on a slow clock beats an earlier edit on a fast clock", () => {
    for (let seed = 0; seed < 30; seed++) {
      // The laptop's clock is 50 seconds ahead of the phone's.
      const cluster = new Cluster(["laptop", "phone"], mulberry32(seed), {
        ...LOSSY,
        skews: { laptop: 50_000, phone: 0 },
      });
      const id = cluster.peer("laptop").add("milk");
      cluster.peer("laptop").setText(id, "laptop edit");
      expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}`).toBeDefined();

      // The phone has now seen the laptop's edit, so its own edit is the later one.
      cluster.peer("phone").setText(id, "phone edit, made later");
      expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}`).toBeDefined();
      expect(textOf(cluster, id), `seed ${seed}`).toEqual([
        "phone edit, made later",
        "phone edit, made later",
      ]);
    }
  });

  it("the last of a series of edits wins even when device clocks are minutes apart, over 50 seeds", () => {
    for (let seed = 0; seed < 50; seed++) {
      const random = mulberry32(seed + 9_000);
      const ids = ["a", "b", "c"];
      const skews = Object.fromEntries(ids.map((id) => [id, randomInt(random, 600_001) - 300_000]));
      const cluster = new Cluster(ids, mulberry32(seed), { ...LOSSY, skews });
      const item = cluster.peer("a").add("start");
      expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}`).toBeDefined();

      let last = "start";
      for (let round = 0; round < 8; round++) {
        const editor = cluster.peers[randomInt(random, ids.length)];
        last = `edit ${round} by ${editor?.id}`;
        editor?.setText(item, last);
        // Everyone sees each edit before the next one is made.
        expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}, round ${round}`).toBeDefined();
      }
      expect(new Set(textOf(cluster, item)), `seed ${seed}`).toEqual(new Set([last]));
    }
  });

  it("two edits made without seeing each other go to the one with the larger stamp, on every device", () => {
    for (let seed = 0; seed < 50; seed++) {
      const random = mulberry32(seed + 3_000);
      const skews = { a: randomInt(random, 20_001) - 10_000, b: randomInt(random, 20_001) - 10_000 };
      const cluster = new Cluster(["a", "b"], mulberry32(seed), { ...LOSSY, skews });
      const id = cluster.peer("a").add("start");
      expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}`).toBeDefined();

      cluster.network.partition([["a"], ["b"]]);
      cluster.peer("a").setText(id, "from a");
      cluster.peer("b").setText(id, "from b");
      const stampA = cluster.peer("a").state.fields.get(id)?.text.stamp as Hlc;
      const stampB = cluster.peer("b").state.fields.get(id)?.text.stamp as Hlc;
      cluster.run(500);
      cluster.network.heal();
      expect(cluster.runUntilConverged(LIMIT_MS), `seed ${seed}`).toBeDefined();

      const expected = compareHlc(stampA, stampB) > 0 ? "from a" : "from b";
      expect(textOf(cluster, id), `seed ${seed}`).toEqual([expected, expected]);
    }
  });

  it("pulls a device with a slow clock forward once it has seen a fast one", () => {
    const cluster = new Cluster(["fast", "slow"], mulberry32(1), {
      skews: { fast: 3_600_000, slow: 0 },
    });
    cluster.peer("fast").add("milk");
    expect(cluster.runUntilConverged(LIMIT_MS)).toBeDefined();
    const slowWall = cluster.peer("slow").clock.current().wall;
    const fastNow = cluster.peer("fast").clock.current().wall;
    // An hour ahead drags the other device's stamps along. This is the known cost of hybrid clocks.
    expect(slowWall).toBeGreaterThanOrEqual(fastNow);
  });
});
