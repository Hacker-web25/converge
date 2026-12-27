import { describe, expect, it } from "vitest";
import { Cluster } from "../src/index";
import { MemoryStore } from "../src/store";
import { mulberry32 } from "./helpers/prng";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = 1_700_000_000_000;
const LOSSY = { dropRate: 0.3, duplicateRate: 0.2, minDelay: 1, maxDelay: 100, gossipEvery: 50 };

function texts(cluster: Cluster, id: string): string[] {
  return cluster.peer(id).items().map((item) => item.text).sort();
}

describe("a device whose clock is an hour ahead, among devices that allow five minutes", () => {
  it("is refused by every other device, which go on syncing among themselves, over 20 seeds", () => {
    for (let seed = 0; seed < 20; seed++) {
      const cluster = new Cluster(["fast", "a", "b", "c"], mulberry32(seed), {
        ...LOSSY,
        skews: { fast: HOUR },
        maxDrift: 5 * MINUTE,
      });
      cluster.peer("fast").add("from the fast one");
      cluster.peer("a").add("milk");
      cluster.peer("b").add("eggs");
      cluster.peer("c").add("bread");
      cluster.run(30_000);

      // The three with the right time hold exactly their own three items, all the same.
      for (const id of ["a", "b", "c"]) {
        expect(texts(cluster, id), `seed ${seed}, ${id}`).toEqual(["bread", "eggs", "milk"]);
      }
      expect(cluster.peer("a").digest(), `seed ${seed}`).toBe(cluster.peer("b").digest());
      expect(cluster.peer("b").digest(), `seed ${seed}`).toBe(cluster.peer("c").digest());
      // The fast one took in everything from them, because their stamps are behind its clock.
      expect(texts(cluster, "fast"), `seed ${seed}`).toEqual(["bread", "eggs", "from the fast one", "milk"]);
    }
  });

  it("is told, by every device that refused it, over 20 seeds", () => {
    for (let seed = 0; seed < 20; seed++) {
      const cluster = new Cluster(["fast", "a", "b"], mulberry32(seed), {
        ...LOSSY,
        skews: { fast: HOUR },
        maxDrift: 5 * MINUTE,
      });
      cluster.peer("fast").add("from the fast one");
      cluster.run(30_000);
      const told = new Set(cluster.refusedBy.filter((entry) => entry.device === "fast").map((entry) => entry.by));
      expect([...told].sort(), `seed ${seed}`).toEqual(["a", "b"]);
      expect(cluster.refusedBy.every((entry) => entry.device === "fast"), `seed ${seed}`).toBe(true);
    }
  });

  it("never lets its stamps move the others' clocks", () => {
    const cluster = new Cluster(["fast", "a", "b"], mulberry32(5), { ...LOSSY, skews: { fast: HOUR }, maxDrift: 5 * MINUTE });
    cluster.peer("fast").add("from the fast one");
    cluster.peer("a").add("milk");
    cluster.run(30_000);
    for (const id of ["a", "b"]) {
      expect(cluster.peer(id).clock.current().wall, id).toBeLessThan(START + MINUTE);
    }
  });

  it("would move every clock an hour into the future if the others had no limit", () => {
    const cluster = new Cluster(["fast", "a", "b"], mulberry32(5), { ...LOSSY, skews: { fast: HOUR } });
    cluster.peer("fast").add("from the fast one");
    cluster.run(30_000);
    expect(cluster.converged()).toBe(true);
    for (const id of ["a", "b"]) {
      expect(cluster.peer(id).clock.current().wall, id).toBeGreaterThanOrEqual(START + HOUR);
    }
  });

  it("keeps the order of items made by devices with the right time, instead of putting the fast one's last for good", () => {
    const cluster = new Cluster(["fast", "a"], mulberry32(3), { ...LOSSY, skews: { fast: HOUR }, maxDrift: 5 * MINUTE });
    cluster.peer("fast").add("from the fast one");
    cluster.run(2_000);
    cluster.peer("a").add("first of the right time");
    cluster.run(2_000);
    cluster.peer("a").add("second of the right time");
    cluster.run(2_000);
    expect(cluster.peer("a").items().map((item) => item.text)).toEqual(["first of the right time", "second of the right time"]);
  });
});

describe("devices whose clocks are a little apart, among devices that allow five minutes", () => {
  it("converge as if there were no limit, over 20 seeds, and nothing is refused", () => {
    for (let seed = 0; seed < 20; seed++) {
      const cluster = new Cluster(["a", "b", "c"], mulberry32(seed), {
        ...LOSSY,
        skews: { a: 2 * MINUTE, b: -2 * MINUTE, c: 0 },
        maxDrift: 5 * MINUTE,
      });
      cluster.peer("a").add("milk");
      cluster.peer("b").add("eggs");
      cluster.peer("c").add("bread");
      expect(cluster.runUntilConverged(120_000), `seed ${seed}`).toBeDefined();
      expect(cluster.refusals, `seed ${seed}`).toEqual([]);
      expect(texts(cluster, "a"), `seed ${seed}`).toEqual(["bread", "eggs", "milk"]);
    }
  });
});

describe("a device that has already stamped far ahead", () => {
  it("is refused even after its clock is put right, and taken in again once time has caught up with its stamps", () => {
    const cluster = new Cluster(["fast", "a"], mulberry32(7), {
      ...LOSSY,
      tickMs: 100,
      skews: { fast: 10 * MINUTE },
      maxDrift: MINUTE,
      storage: () => [new MemoryStore()],
    });
    cluster.peer("fast").add("written with the clock ten minutes fast");
    cluster.run(5_000);
    expect(cluster.peer("a").items()).toEqual([]);

    // The clock is put right, but what the device wrote stays stamped ten minutes ahead, and its
    // clock does not go back past its own stamps.
    cluster.restart("fast", -10 * MINUTE);
    cluster.run(5_000);
    expect(cluster.peer("a").items()).toEqual([]);

    // Nine minutes on, the others' clocks are within a minute of those stamps.
    cluster.run(9 * MINUTE);
    expect(cluster.runUntilConverged(120_000)).toBeDefined();
    expect(texts(cluster, "a")).toEqual(["written with the clock ten minutes fast"]);
  });
});
