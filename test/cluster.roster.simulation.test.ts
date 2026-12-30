import { describe, expect, it } from "vitest";
import { Cluster, MemoryStore, type Peer, type Store } from "../src/index";
import { newLog, recordChange, type ChecklistLog } from "./helpers/checklist-sim";
import { expectedItems } from "./helpers/checklist-model";
import { mulberry32, pick, randomInt } from "./helpers/prng";

const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];
/** The devices that join one after another, after the three the history starts with. */
const LATER = ["d", "e", "f"];
const LIVE = ["a", "b", "c", "d"];

/** One random edit of one device, recorded in the log. Removals are common, so there is a lot to forget. */
function edit(random: () => number, peer: Peer, log: ChecklistLog, label: string): void {
  const before = peer.state;
  const visible = peer.items().map((item) => item.id);
  const hidden = [...peer.state.fields.keys()].filter((id) => !visible.includes(id));
  const roll = random();
  if (roll < 0.3 || (visible.length === 0 && hidden.length === 0)) peer.add(label);
  else if (roll < 0.4 && visible.length > 0) peer.setText(pick(random, visible), label);
  else if (roll < 0.5 && visible.length > 0) peer.setDone(pick(random, visible), random() < 0.5);
  else if (roll < 0.8 && visible.length > 0) peer.remove(pick(random, visible));
  else if (hidden.length > 0) peer.restore(pick(random, hidden));
  else peer.add(label);
  recordChange(log, before, peer.state);
}

function randomSplit(random: () => number, ids: readonly string[]): string[][] {
  const shuffled = [...ids];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(random, i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j] as string, shuffled[i] as string];
  }
  const cut = 1 + randomInt(random, ids.length - 1);
  return [shuffled.slice(0, cut), shuffled.slice(cut)];
}

export interface Run {
  readonly cluster: Cluster;
  readonly log: ChecklistLog;
  /** Every tag that some device forgot the removal of, as soon as any device did. */
  readonly forgotten: ReadonlySet<string>;
  /** How long after the network healed the devices took to hold one list, one roster and no removal, if they did. */
  readonly settledAfterMs: number | undefined;
  readonly forgottenDuringRun: number;
  readonly joins: number;
  readonly restarts: number;
  readonly removalsAtHeal: number;
  readonly rosterMessages: number;
}

/**
 * A random history on a network that loses, repeats and reorders messages: three devices found a roster,
 * more are admitted at random times by random members (a device that is cut off, or has not heard
 * of the others yet, admits them too), edits, partitions and restarts go on, and devices forget what they
 * can by the roster they hold. After every step no device claims another holds a removal that it never
 * held, no forgotten add is alive anywhere, no roster has lost a name, and a device that is not on a roster
 * holds no list. With `dead`, one admitted device is cut off for good, so nobody may forget anything. With
 * `eager`, every device tries to forget after every tick of the network (10 ms) and everything is checked
 * after each of them, so the moment a device forgets too soon is not missed.
 */
export function simulate(seed: number, mode: "plain" | "dead" | "eager" = "plain", steps = 110): Run {
  const dead = mode === "dead";
  const eager = mode === "eager";
  const random = mulberry32(seed);
  const restartRandom = mulberry32(seed + 2);
  const copies = new Map<string, readonly Store[]>();
  const cluster = new Cluster(["a"], mulberry32(seed + 1), {
    dropRate: pick(random, [0, 0.2, 0.4]),
    duplicateRate: pick(random, [0, 0.2, 0.4]),
    minDelay: 1,
    maxDelay: pick(random, [10, 100, 300]),
    gossipEvery: 40,
    skews: Object.fromEntries([...LIVE, "e", "f", "z"].map((id) => [id, randomInt(random, 20_001) - 10_000])),
    storage: (id) => {
      if (!copies.has(id)) copies.set(id, [new MemoryStore(), new MemoryStore()]);
      return copies.get(id) as readonly Store[];
    },
    peer: { wholeStateUpTo: 6, pieceSize: 4 },
  });
  const log = newLog();
  const forgotten = new Set<string>();
  const heldEver = new Map<string, Set<string>>();
  const everRoster = new Map<string, Set<string>>();
  let forgottenDuringRun = 0;
  let joins = 0;
  let restarts = 0;

  const ids = (): string[] => cluster.peers.map((peer) => peer.id);

  /** Note which devices hold which removals right now. It is called before a device can lose one, so none is missed. */
  const observe = (): void => {
    for (const peer of cluster.peers) {
      for (const tag of peer.state.items.removed) {
        const holders = heldEver.get(tag) ?? new Set<string>();
        holders.add(peer.id);
        heldEver.set(tag, holders);
      }
    }
  };

  /** A device forgets what it can by the roster it holds, and the tags it forgot are noted. */
  const clearDevice = (id: string): void => {
    observe();
    const peer = cluster.peer(id);
    const ready = peer.clearable();
    const count = peer.clear();
    if (!peer.isMember()) expect(count, `${id} is on no roster and forgot something`).toBe(0);
    if (count > 0) {
      for (const tag of ready) forgotten.add(tag);
      forgottenDuringRun += count;
    }
  };

  const check = (where: string): void => {
    observe();
    for (const viewer of cluster.peers) {
      for (const tag of viewer.state.items.removed) {
        for (const holder of viewer.holdersOfRemoval(tag)) {
          expect(heldEver.get(tag)?.has(holder), `${where}: ${viewer.id} thinks ${holder} holds ${tag}`).toBe(true);
        }
      }
      for (const [tag] of viewer.state.items.adds) {
        if (viewer.state.items.removed.has(tag)) continue;
        expect(forgotten.has(tag), `${where}: ${viewer.id} holds the add ${tag}, whose removal was forgotten, alive`).toBe(false);
      }
      // Rosters only grow, over restarts too, and name only devices that exist.
      const before = everRoster.get(viewer.id) ?? new Set<string>();
      const now = new Set(viewer.members());
      for (const name of before) expect(now.has(name), `${where}: ${viewer.id} lost ${name} from its roster`).toBe(true);
      for (const name of now) expect(ids(), `${where}: ${viewer.id} counts ${name}, which is no device`).toContain(name);
      everRoster.set(viewer.id, now);
      // A device on no roster is given no list.
      if (!viewer.isMember()) expect(viewer.state.fields.size, `${where}: ${viewer.id} is on no roster and holds a list`).toBe(0);
    }
  };

  const members = (): Peer[] => cluster.peers.filter((peer) => peer.isMember());

  // The first three devices found a roster and admit each other.
  cluster.found("a");
  cluster.join("b", "a");
  cluster.join("c", "a");
  if (dead) {
    cluster.join("d", "a");
    cluster.join("z", "a");
    // Wait until the four that stay hear of z and of each other, then z is cut off for good.
    for (let waited = 0; waited < 60_000 && !LIVE.every((id) => cluster.peer(id).isMember() && cluster.peer(id).members().includes("z")); waited += 50) {
      cluster.run(50);
    }
    expect(LIVE.every((id) => cluster.peer(id).members().includes("z")), `seed ${seed}: the roster did not reach the live devices`).toBe(true);
    cluster.network.partition([LIVE]);
  }

  let partitioned = false;
  for (let step = 0; step < steps; step++) {
    const wait = 10 + randomInt(random, 50);
    if (eager) {
      for (let left = wait; left > 0; left -= 10) {
        cluster.run(Math.min(10, left));
        for (const id of ids()) clearDevice(id);
        check(`seed ${seed}, step ${step}, ${left} ms to go`);
      }
    } else {
      cluster.run(wait);
    }
    observe();
    const roll = random();
    if (!dead && roll < 0.06) {
      cluster.network.partition(randomSplit(random, ids()));
      partitioned = true;
    } else if (!dead && roll < 0.12) {
      cluster.network.heal();
      partitioned = false;
    } else if (!dead && roll < 0.2 && joins < LATER.length) {
      // Any device on a roster may admit; a cut-off one does, and the news reaches the others later.
      cluster.join(LATER[joins] as string, pick(random, members()).id);
      joins++;
    }
    if (random() < 0.6) {
      const live = dead ? members().filter((peer) => peer.id !== "z") : members();
      edit(random, pick(random, live), log, `${pick(random, WORDS)} #${step}`);
    }
    if (random() < 0.45) clearDevice(pick(random, dead ? LIVE : ids()));
    if (restartRandom() < 0.1) {
      observe();
      restarts++;
      cluster.restart(pick(restartRandom, dead ? LIVE : ids()), randomInt(restartRandom, 120_001) - 60_000);
    }
    check(`seed ${seed}, step ${step}${partitioned ? " (partitioned)" : ""}`);
  }

  if (!dead) cluster.network.heal();
  const live = (): Peer[] => (dead ? LIVE.map((id) => cluster.peer(id)) : cluster.peers);
  const allEqual = (): boolean => {
    const [first, ...rest] = live();
    return rest.every((peer) => peer.digest() === (first as Peer).digest());
  };
  const removalsAtHeal = cluster.peers.reduce((sum, peer) => sum + peer.state.items.removed.size, 0);
  let settledAfterMs: number | undefined;
  for (let elapsed = 0; elapsed <= (dead ? 20_000 : 120_000); elapsed += 100) {
    const everyoneAgrees = new Set(live().map((peer) => peer.members().join())).size === 1;
    if (allEqual() && everyoneAgrees && (dead || live().every((peer) => peer.state.items.removed.size === 0))) {
      settledAfterMs = elapsed;
      if (!dead) break;
    }
    cluster.run(100);
    observe();
    for (const peer of live()) clearDevice(peer.id);
    check(`seed ${seed}, settling at ${elapsed} ms`);
  }
  return {
    cluster,
    log,
    forgotten,
    settledAfterMs,
    forgottenDuringRun,
    joins,
    restarts,
    removalsAtHeal,
    rosterMessages: cluster.sentByKind.roster,
  };
}

const SEEDS = 30;

describe.each(["plain", "eager"] as const)("devices that join and forget removals over random histories (%s)", (mode) => {
  const runs = Array.from({ length: SEEDS }, (_, seed) => simulate(seed, mode));

  it("ends with every device holding the same roster, which names all of them, and the same list with no removal at all", () => {
    for (const [seed, run] of runs.entries()) {
      expect(run.settledAfterMs, `seed ${seed}: did not settle`).toBeDefined();
      const names = run.cluster.peers.map((peer) => peer.id).sort();
      for (const peer of run.cluster.peers) {
        expect(peer.members(), `seed ${seed}: ${peer.id}`).toEqual(names);
        expect(peer.state.items.removed.size, `seed ${seed}: ${peer.id}`).toBe(0);
      }
    }
  });

  it("leaves every device with exactly the list the edit log says, so nothing came back and nothing was lost", () => {
    for (const [seed, run] of runs.entries()) {
      const expected = expectedItems(run.log);
      for (const peer of run.cluster.peers) {
        const actual = peer
          .items()
          .map((item) => ({ id: item.id, text: item.text, done: item.done }))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        expect(actual, `seed ${seed}: ${peer.id}`).toEqual(expected);
      }
    }
  });

  it("keeps every removed item's registers, also on the devices that joined after the removal was forgotten", () => {
    for (const [seed, run] of runs.entries()) {
      const everAdded = new Set(run.log.adds.values());
      for (const peer of run.cluster.peers) {
        expect(new Set(peer.state.fields.keys()), `seed ${seed}: ${peer.id}`).toEqual(everAdded);
      }
    }
  });

  it("is not easy: devices join, removals pile up and are forgotten while the history runs, and devices restart", () => {
    const sum = (pick: (run: Run) => number) => runs.reduce((total, run) => total + pick(run), 0);
    expect(sum((run) => run.joins)).toBeGreaterThan(SEEDS * 1.5);
    expect(sum((run) => run.removalsAtHeal)).toBeGreaterThan(150);
    expect(sum((run) => run.forgottenDuringRun)).toBeGreaterThan(150);
    expect(sum((run) => run.restarts)).toBeGreaterThan(80);
    expect(sum((run) => run.rosterMessages)).toBeGreaterThan(SEEDS * 10);
    expect(runs.filter((run) => run.forgotten.size > 0).length).toBeGreaterThan(SEEDS * 0.7);
  });
});

describe("a member that is cut off for good, over random histories", () => {
  const runs = Array.from({ length: SEEDS }, (_, seed) => simulate(seed, "dead"));

  it("makes every device wait for it: nothing is forgotten, and the devices still reach it with the same list", () => {
    for (const [seed, run] of runs.entries()) {
      expect(run.forgotten.size, `seed ${seed}`).toBe(0);
      expect(run.forgottenDuringRun, `seed ${seed}`).toBe(0);
      expect(run.settledAfterMs, `seed ${seed}: the devices that can talk did not settle`).toBeDefined();
      const expected = expectedItems(run.log);
      for (const id of LIVE) {
        const actual = run.cluster
          .peer(id)
          .items()
          .map((item) => ({ id: item.id, text: item.text, done: item.done }))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        expect(actual, `seed ${seed}: ${id}`).toEqual(expected);
      }
    }
  });

  it("is not easy: removals pile up on the devices that wait, and they restart", () => {
    const removed = runs.reduce((total, run) => total + run.removalsAtHeal, 0);
    expect(removed).toBeGreaterThan(150);
    expect(runs.reduce((total, run) => total + run.restarts, 0)).toBeGreaterThan(40);
  });
});
