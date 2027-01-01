import { describe, expect, it } from "vitest";
import { Cluster, parseTag, type Peer, type Store } from "../src/index";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

const IDS = ["a", "b", "c", "d", "e"];
/** The devices that stay, and can retire others. */
const KEEPERS = ["a", "b", "c"];
/** The devices that are retired, one after another, and go on writing, restarting and coming back. */
const VICTIMS = ["d", "e"];
const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];

/** One random edit of one device. Removals are common, so there is a lot to forget. */
function edit(random: () => number, peer: Peer, label: string): void {
  const visible = peer.items().map((item) => item.id);
  const hidden = [...peer.state.fields.keys()].filter((id) => !visible.includes(id));
  const roll = random();
  if (roll < 0.3 || (visible.length === 0 && hidden.length === 0)) peer.add(label);
  else if (roll < 0.4 && visible.length > 0) peer.setText(pick(random, visible), label);
  else if (roll < 0.5 && visible.length > 0) peer.setDone(pick(random, visible), random() < 0.5);
  else if (roll < 0.8 && visible.length > 0) peer.remove(pick(random, visible));
  else if (hidden.length > 0) peer.restore(pick(random, hidden));
  else peer.add(label);
}

function randomSplit(random: () => number): string[][] {
  const shuffled = [...IDS];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(random, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j] as string, shuffled[i] as string];
  }
  const cut = 1 + randomInt(random, IDS.length - 1);
  return [shuffled.slice(0, cut), shuffled.slice(cut)];
}

export interface Run {
  readonly cluster: Cluster;
  readonly settledAfterMs: number | undefined;
  /** How many devices were retired, of the devices that were to be. */
  readonly retirements: number;
  /** Removals that a device that counts forgot after the first device was retired. */
  readonly forgottenAfterRetirement: number;
  /** Retired devices that, at the end, held an add alive whose removal the devices that count had forgotten. */
  readonly dangerous: number;
  /** Retired devices whose retirement every device that counts had heard of, and whose adds were then counted. */
  readonly frozen: number;
  readonly restarts: number;
  readonly crashes: number;
}

/**
 * A random history of five devices on a network that loses, repeats and reorders messages, with partitions,
 * restarts and saves that crash, in which devices forget what they can as they go (with no roster given: each by the
 * devices it counts). Two of the devices, d and e, are retired at random moments by a random one of a, b and c, and
 * go on writing, restarting and greeting as they did. After every step:
 *
 * - no device that counts holds an add alive whose removal any device forgot;
 * - once every device has heard of a retirement, or that it was retired itself, nothing that the retired device
 *   wrote gets into the list of a device that stays alive, unless some device held it when the last heard.
 *
 * At the end the network is healed and the devices go on forgetting until a, b and c hold one list and no removal,
 * and each retired device has been told it is retired.
 */
export function simulate(seed: number, steps = 100): Run {
  const random = mulberry32(seed);
  const crashRandom = mulberry32(seed + 2);
  const copies = new Map(IDS.map((id) => [id, [new TearingStore(), new TearingStore()] as const]));
  const cluster = new Cluster(IDS, mulberry32(seed + 1), {
    dropRate: pick(random, [0, 0.2, 0.4]),
    duplicateRate: pick(random, [0, 0.2, 0.4]),
    minDelay: 1,
    maxDelay: pick(random, [10, 100, 300]),
    gossipEvery: 40,
    skews: Object.fromEntries(IDS.map((id) => [id, randomInt(random, 20_001) - 10_000])),
    storage: (id) => copies.get(id) as readonly Store[],
    peer: { wholeStateUpTo: 6, pieceSize: 4 },
  });

  // One roster of all five, taken in by every device before anything else happens.
  cluster.found("a");
  for (const id of IDS.slice(1)) cluster.peer("a").admit(id);
  for (let waited = 0; waited < 20_000 && cluster.peers.some((peer) => !peer.isMember()); waited += 20) cluster.run(20);
  for (const peer of cluster.peers) expect(peer.isMember(), `seed ${seed}: ${peer.id} was told the roster`).toBe(true);

  const forgotten = new Set<string>();
  const retired: string[] = [];
  const frozenTags = new Map<string, ReadonlySet<string>>();
  let forgottenAfterRetirement = 0;
  let restarts = 0;
  let crashes = 0;

  const survivors = (): Peer[] => cluster.peers.filter((peer) => !VICTIMS.includes(peer.id));

  const clearDevice = (id: string): void => {
    const peer = cluster.peer(id);
    const ready = peer.clearable();
    const count = peer.clear();
    if (count > 0) {
      for (const tag of ready) forgotten.add(tag);
      if (retired.length > 0 && !VICTIMS.includes(id)) forgottenAfterRetirement += count;
    }
  };

  const restart = (id: string): Peer => {
    restarts++;
    return cluster.restart(id, randomInt(crashRandom, 120_001) - 60_000);
  };

  /** The adds of a retired device that any other device holds, whether they are removed or not, and whether it counts or not. */
  const heldFrom = (victim: string): Set<string> => {
    const tags = new Set<string>();
    for (const peer of cluster.peers) {
      if (peer.id === victim) continue;
      for (const [tag] of peer.state.items.adds) if (parseTag(tag)?.node === victim) tags.add(tag);
    }
    return tags;
  };

  /** A device that has heard of the retirement, or has heard it is retired itself, and so passes nothing of the victim on. */
  const knows = (peer: Peer, victim: string): boolean => peer.id === victim || peer.isRetired() || peer.retiredDevices().includes(victim);

  const check = (where: string): void => {
    for (const peer of survivors()) {
      for (const [tag] of peer.state.items.adds) {
        if (peer.state.items.removed.has(tag)) continue;
        expect(forgotten.has(tag), `${where}: ${peer.id} holds the add ${tag}, whose removal was forgotten, alive`).toBe(false);
      }
    }
    for (const victim of retired) {
      const frozen = frozenTags.get(victim);
      if (frozen === undefined) {
        // Until every other device has heard, one that has not may still take in what the victim wrote and pass it on.
        if (cluster.peers.every((peer) => knows(peer, victim))) frozenTags.set(victim, heldFrom(victim));
        continue;
      }
      for (const peer of survivors()) {
        for (const [tag] of peer.state.items.adds) {
          if (parseTag(tag)?.node !== victim || peer.state.items.removed.has(tag)) continue;
          expect(frozen.has(tag), `${where}: ${peer.id} holds ${tag}, written by ${victim}, alive, and it was in no list when every device had retired ${victim}`).toBe(true);
        }
      }
    }
  };

  // Two retirements, at random steps, each by a random device that stays, of the devices that are to be retired.
  const retireAt = [10 + randomInt(random, 30), 50 + randomInt(random, 30)];
  for (let step = 0; step < steps; step++) {
    cluster.run(10 + randomInt(random, 50));
    const roll = random();
    if (roll < 0.06) cluster.network.partition(randomSplit(random));
    else if (roll < 0.12) cluster.network.heal();
    if (random() < 0.6) edit(random, pick(random, cluster.peers), `${pick(random, WORDS)} #${step}`);
    if (random() < 0.5) clearDevice(pick(random, IDS));
    const due = retireAt.indexOf(step);
    if (due >= 0) {
      const victim = VICTIMS[due] as string;
      if (cluster.retire(pick(random, KEEPERS), victim)) retired.push(victim);
    }

    if (crashRandom() < 0.12) {
      const id = pick(crashRandom, IDS);
      const kind = pick(crashRandom, ["restart", "clear", "edit"] as const);
      if (kind === "restart") restart(id);
      else {
        // The save is cut short: one of the device's copies is torn, and the device starts again.
        const mine = copies.get(id) as readonly TearingStore[];
        (mine[randomInt(crashRandom, 2)] as TearingStore).tearNextWrite(randomInt(crashRandom, 800), pick<TearMode>(crashRandom, ["truncate", "overlay"]));
        try {
          if (kind === "clear") clearDevice(id);
          else edit(crashRandom, cluster.peer(id), `crash ${step}`);
        } catch (error) {
          if (!(error instanceof Crash)) throw error;
          crashes++;
          restart(id);
        } finally {
          for (const copy of mine) copy.disarm();
        }
      }
    }
    check(`seed ${seed}, step ${step}`);
  }

  cluster.network.heal();
  let settledAfterMs: number | undefined;
  for (let elapsed = 0; elapsed <= 120_000; elapsed += 100) {
    const [first, ...rest] = survivors();
    const agree = rest.every((peer) => peer.digest() === (first as Peer).digest());
    if (agree && survivors().every((peer) => peer.state.items.removed.size === 0) && cluster.peers.every((peer) => !VICTIMS.includes(peer.id) || peer.isRetired())) {
      settledAfterMs = elapsed;
      break;
    }
    cluster.run(100);
    for (const id of IDS) clearDevice(id);
    check(`seed ${seed}, settling at ${elapsed} ms`);
  }

  let dangerous = 0;
  for (const victim of VICTIMS) {
    const peer = cluster.peer(victim);
    const alive = [...peer.state.items.adds.keys()].filter((tag) => !peer.state.items.removed.has(tag));
    if (alive.some((tag) => forgotten.has(tag))) dangerous++;
  }
  return { cluster, settledAfterMs, retirements: retired.length, forgottenAfterRetirement, dangerous, frozen: frozenTags.size, restarts, crashes };
}

const SEEDS = 30;

describe("retiring devices over random histories", () => {
  const runs = Array.from({ length: SEEDS }, (_, seed) => simulate(seed));

  it("ends with the devices that stay holding one list and no removal, and each retired device told that it is", () => {
    for (const [seed, run] of runs.entries()) {
      expect(run.settledAfterMs, `seed ${seed}: did not settle`).toBeDefined();
      const [first, ...rest] = run.cluster.peers.filter((peer) => KEEPERS.includes(peer.id) || peer.id === "a");
      for (const peer of rest) expect(peer.digest(), `seed ${seed}: ${peer.id}`).toBe((first as Peer).digest());
      for (const victim of VICTIMS) {
        expect(run.cluster.peer(victim).isRetired(), `seed ${seed}: ${victim}`).toBe(true);
        for (const keeper of KEEPERS) expect(run.cluster.peer(keeper).members(), `seed ${seed}: ${keeper}`).toEqual(KEEPERS);
      }
    }
  });

  it("is not easy: retirements happen, removals are forgotten after them, and a retired device returns holding what was forgotten", () => {
    expect(runs.every((run) => run.retirements === 2)).toBe(true);
    expect(runs.filter((run) => run.forgottenAfterRetirement > 0).length).toBeGreaterThanOrEqual(SEEDS * 0.6);
    expect(runs.filter((run) => run.dangerous > 0).length).toBeGreaterThanOrEqual(SEEDS * 0.2);
    expect(runs.filter((run) => run.frozen === 2).length).toBeGreaterThanOrEqual(SEEDS * 0.8);
    expect(runs.reduce((sum, run) => sum + run.restarts, 0)).toBeGreaterThan(SEEDS);
    expect(runs.reduce((sum, run) => sum + run.crashes, 0)).toBeGreaterThan(0);
  });
});
