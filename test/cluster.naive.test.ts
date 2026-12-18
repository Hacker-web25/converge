import { describe, expect, it } from "vitest";
import { Cluster, SimNetwork, type NetworkOptions } from "../src/index";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const IDS = ["a", "b", "c", "d"];
const KEYS = ["milk", "eggs", "bread"];
const SEEDS = 100;
const SLOW_TEST_MS = 60_000;

const BAD_NETWORK: NetworkOptions = { dropRate: 0.2, duplicateRate: 0.3, minDelay: 1, maxDelay: 300 };
const NO_LOSS: NetworkOptions = { duplicateRate: 0.3, minDelay: 1, maxDelay: 300 };

/**
 * The simplest scheme there is: every edit is applied locally and sent to the
 * others as "set this key to this value", and each device applies whatever
 * arrives, when it arrives. No stamps, no merge, no re-sync.
 */
function naiveRun(seed: number, options: NetworkOptions, minGapMs = 0): boolean {
  const random = mulberry32(seed);
  const network = new SimNetwork<{ key: string; value: string }>(mulberry32(seed + 1), options);
  const values = new Map<string, Map<string, string>>();
  for (const id of IDS) {
    const mine = new Map<string, string>();
    values.set(id, mine);
    network.register(id, (_from, { key, value }) => mine.set(key, value));
  }
  for (let edit = 0; edit < 40; edit++) {
    network.advance(minGapMs + randomInt(random, 100));
    const writer = pick(random, IDS);
    const key = pick(random, KEYS);
    const value = `${writer} edit ${edit}`;
    values.get(writer)?.set(key, value);
    for (const other of IDS.filter((id) => id !== writer)) network.send(writer, other, { key, value });
  }
  network.advance(10_000);
  const snapshots = IDS.map((id) => JSON.stringify([...(values.get(id) ?? [])].sort()));
  return new Set(snapshots).size === 1;
}

/** The same kind of schedule on the real system: edits to three shared items. */
function realRun(seed: number, options: NetworkOptions): boolean {
  const random = mulberry32(seed);
  const cluster = new Cluster(IDS, mulberry32(seed + 1), { ...options, gossipEvery: 100 });
  const ids = KEYS.map((key) => cluster.peer("a").add(key));
  if (cluster.runUntilConverged(120_000) === undefined) return false;
  for (let edit = 0; edit < 40; edit++) {
    cluster.run(randomInt(random, 100) + 1);
    const writer = pick(random, cluster.peers);
    writer.setText(pick(random, ids), `${writer.id} edit ${edit}`);
  }
  return cluster.runUntilConverged(120_000) !== undefined;
}

describe("why the stamps, the merge and the re-sync are needed", () => {
  it(
    "naive edit forwarding leaves devices disagreeing on most runs over a bad network",
    () => {
      let agreed = 0;
      for (let seed = 0; seed < SEEDS; seed++) if (naiveRun(seed, BAD_NETWORK)) agreed++;
      expect(agreed).toBeLessThan(SEEDS * 0.1);
    },
    SLOW_TEST_MS,
  );

  it(
    "naive edit forwarding still disagrees often when nothing is lost, because messages are reordered",
    () => {
      let agreed = 0;
      for (let seed = 0; seed < SEEDS; seed++) if (naiveRun(seed, NO_LOSS)) agreed++;
      expect(agreed).toBeLessThan(SEEDS * 0.5);
    },
    SLOW_TEST_MS,
  );

  it(
    "naive edit forwarding is fine when the network is perfect and no two edits overlap in time",
    () => {
      let agreed = 0;
      for (let seed = 0; seed < SEEDS; seed++) {
        if (naiveRun(seed, { minDelay: 1, maxDelay: 1 }, 1)) agreed++;
      }
      expect(agreed).toBe(SEEDS);
    },
    SLOW_TEST_MS,
  );

  it("naive edit forwarding breaks even on a perfect network if two devices write at the same instant", () => {
    const network = new SimNetwork<string>(mulberry32(1), { minDelay: 1, maxDelay: 1 });
    const value = { a: "start", b: "start" };
    network.register("a", (_from, message) => (value.a = message));
    network.register("b", (_from, message) => (value.b = message));

    // Both devices set the same field at the same moment.
    value.a = "from a";
    value.b = "from b";
    network.send("a", "b", "from a");
    network.send("b", "a", "from b");
    network.advance(1_000);

    // Each one applied the other's value last, so they swapped and now disagree for good.
    expect(value).toEqual({ a: "from b", b: "from a" });

    // The real system picks one winner for both.
    const cluster = new Cluster(["a", "b"], mulberry32(1), { minDelay: 1, maxDelay: 1 });
    const id = cluster.peer("a").add("start");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    cluster.peer("a").setText(id, "from a");
    cluster.peer("b").setText(id, "from b");
    expect(cluster.runUntilConverged(10_000)).toBeDefined();
    expect(cluster.peer("a").items()).toEqual(cluster.peer("b").items());
  });

  it(
    "the real system agrees on every run over the same bad network",
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        expect(realRun(seed, BAD_NETWORK), `seed ${seed}`).toBe(true);
      }
    },
    SLOW_TEST_MS,
  );

  it(
    "and on every run when messages are only reordered and duplicated",
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        expect(realRun(seed, NO_LOSS), `seed ${seed}`).toBe(true);
      }
    },
    SLOW_TEST_MS,
  );
});
