import { describe, expect, it } from "vitest";
import { Cluster, isUnmanaged, loadChecklist, type Peer, type Store, type SyncMessage } from "../src/index";
import { newLog, recordChange } from "./helpers/checklist-sim";
import { mulberry32, pick, randomInt } from "./helpers/prng";
import { Crash, TearingStore, type TearMode } from "./helpers/tearing-store";

/** The devices that join one after another, after the one the history starts with. */
const LATER = ["b", "c", "d", "e"];
const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];

export interface Run {
  readonly cluster: Cluster;
  /** How long after the network healed the devices took to hold one list and one roster, if they did. */
  readonly settledAfterMs: number | undefined;
  readonly restarts: number;
  /** Saves cut short by a crash, of any kind. */
  readonly tornSaves: number;
  /** Of those, the ones that were saving a roster: an admission, or a roster taken in from another device. */
  readonly tornRosterSaves: number;
  /** Restarts of a device that was joining and had been told nothing yet. */
  readonly joiningRestarts: number;
  /** Admissions that a crash lost, and that were made again. */
  readonly lostAdmissions: number;
  readonly joins: number;
  /** Items that a device wrote while it was waiting for a roster, and that were saved. */
  readonly waitingWrites: readonly string[];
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

/**
 * A random history in which every device saves to two copies that can be cut short, on a network that loses, repeats
 * and reorders messages. One device founds a roster and others join it, admitted by random members, while devices
 * edit, restart, and crash in the middle of saving a roster: in an admission, in a roster taken in from another device,
 * and in an edit that carries the roster along. After every step:
 *
 * - no device is open: each is on a roster or waiting for one, whatever it went through;
 * - a roster only grows, over crashes too;
 * - a device that was waiting for a roster and had been told nothing is still waiting after a restart;
 * - a device that restarts holds every item it held, and so does one that wrote while it was waiting;
 * - every name a device ever told another device is in its copies, so the copies hold what the device has said;
 * - a device that is on no roster holds nothing it did not write itself.
 *
 * Devices that are waiting for a roster write too, at once or later, since a late joiner can. At the end the
 * network is healed, an admission that a crash lost is made again, and every device must hold the same roster, which
 * names all of them, and the same list, with everything that a device wrote while it was waiting.
 */
export function simulate(seed: number, steps = 110): Run {
  const random = mulberry32(seed);
  const crashRandom = mulberry32(seed + 2);
  const writeRandom = mulberry32(seed + 3);
  const copies = new Map<string, TearingStore[]>();
  const cluster = new Cluster(["a"], mulberry32(seed + 1), {
    dropRate: pick(random, [0, 0.2, 0.4]),
    duplicateRate: pick(random, [0, 0.2, 0.4]),
    minDelay: 1,
    maxDelay: pick(random, [10, 100, 300]),
    gossipEvery: 40,
    skews: Object.fromEntries(["a", ...LATER].map((id) => [id, randomInt(random, 20_001) - 10_000])),
    storage: (id) => {
      if (!copies.has(id)) copies.set(id, [new TearingStore(), new TearingStore()]);
      return copies.get(id) as Store[];
    },
    peer: { wholeStateUpTo: 6, pieceSize: 4 },
  });
  const told = new Map<string, Set<string>>();
  // Note every name each device puts on a roster message, at the moment the message leaves.
  const network = cluster.network as unknown as { send: (from: string, to: string, message: SyncMessage) => void };
  const send = network.send.bind(cluster.network);
  network.send = (from, to, message) => {
    if (message.kind === "roster") {
      const names = told.get(from) ?? new Set<string>();
      for (const name of message.roster) names.add(name);
      told.set(from, names);
    }
    send(from, to, message);
  };

  const everRoster = new Map<string, Set<string>>();
  const log = newLog();
  let restarts = 0;
  let tornSaves = 0;
  let tornRosterSaves = 0;
  let joiningRestarts = 0;
  let lostAdmissions = 0;
  let joins = 0;
  const lost: { by: string; name: string }[] = [];
  /** How many times a device tried to write while it was waiting for a roster, and the items that were saved. */
  const wroteWhileWaiting = new Map<string, number>();
  const waitingWrites: string[] = [];

  const ids = (): string[] => cluster.peers.map((peer) => peer.id);
  const members = (): Peer[] => cluster.peers.filter((peer) => peer.isMember());

  const check = (where: string): void => {
    for (const peer of cluster.peers) {
      expect(isUnmanaged(peer.membership()), `${where}: ${peer.id} is open, on no roster and not waiting for one`).toBe(false);
      const before = everRoster.get(peer.id) ?? new Set<string>();
      const now = new Set(peer.members());
      for (const name of before) expect(now.has(name), `${where}: ${peer.id} lost ${name} from its roster`).toBe(true);
      everRoster.set(peer.id, now);
      if (!peer.isMember()) {
        const own = wroteWhileWaiting.get(peer.id) ?? 0;
        expect(peer.state.items.adds.size, `${where}: ${peer.id} is on no roster and holds more than it wrote`).toBeLessThanOrEqual(own);
      }
      const saved = loadChecklist(copies.get(peer.id) as Store[]);
      expect(saved.outcome, `${where}: ${peer.id} has nothing readable`).not.toBe("unreadable");
      for (const name of told.get(peer.id) ?? []) {
        expect(saved.membership.roster.has(name), `${where}: ${peer.id} told of ${name} and did not save it`).toBe(true);
      }
    }
  };

  /** Restart a device, and check what it comes back as. */
  const restartDevice = (id: string): Peer => {
    const before = cluster.peer(id);
    const waiting = before.membership().joining;
    restarts++;
    const after = cluster.restart(id, randomInt(crashRandom, 240_001) - 120_000);
    if (waiting) {
      joiningRestarts++;
      expect(after.membership().joining || after.members().length > 0, `${id} was waiting for a roster and came back open`).toBe(true);
    }
    for (const name of before.members()) expect(after.members(), `${id} lost ${name} in a restart`).toContain(name);
    const held = new Set(after.items().map((item) => item.id));
    for (const item of before.items()) expect(held.has(item.id), `${id} lost "${item.text}" in a restart`).toBe(true);
    return after;
  };

  /** A device dies while saving: one of its two copies is cut short, then it restarts. */
  const crashDuringSave = (id: string, act: () => void, saving: "roster" | "edit"): void => {
    const mine = copies.get(id) as TearingStore[];
    const target = mine[randomInt(crashRandom, 2)] as TearingStore;
    target.tearNextWrite(randomInt(crashRandom, 700), pick<TearMode>(crashRandom, ["truncate", "overlay"]));
    try {
      act();
    } catch (error) {
      if (!(error instanceof Crash)) throw error;
      tornSaves++;
      if (saving === "roster") tornRosterSaves++;
      restartDevice(id);
    } finally {
      for (const copy of mine) copy.disarm();
    }
  };

  /** A device that is waiting for a roster writes an item, and a save of it may be cut short. */
  const writeWhileWaiting = (id: string, step: number): void => {
    wroteWhileWaiting.set(id, (wroteWhileWaiting.get(id) ?? 0) + 1);
    let added: string | undefined;
    const action = () => {
      added = cluster.peer(id).add(`${pick(writeRandom, WORDS)} #${step} on ${id}`);
    };
    if (writeRandom() < 0.15) crashDuringSave(id, action, "edit");
    else action();
    if (added !== undefined) waitingWrites.push(added);
  };

  cluster.found("a");
  for (let step = 0; step < steps; step++) {
    cluster.run(10 + randomInt(random, 50));
    const roll = random();
    if (roll < 0.06) {
      cluster.network.partition(randomSplit(random, ids()));
    } else if (roll < 0.12) {
      cluster.network.heal();
    } else if (roll < 0.26 && joins < LATER.length) {
      const name = LATER[joins] as string;
      const via = pick(random, members()).id;
      cluster.addDevice(name);
      joins++;
      // A device that is joining can write at once, before it has been told anything.
      if (writeRandom() < 0.5) writeWhileWaiting(name, step);
      if (crashRandom() < 0.4) {
        // The admission is saved by a device that crashes in the middle of it.
        crashDuringSave(via, () => cluster.peer(via).admit(name), "roster");
        if (!cluster.peer(via).members().includes(name)) lost.push({ by: via, name });
      } else {
        cluster.peer(via).admit(name);
      }
      // The new device restarts before it has heard anything, in some of the runs.
      if (crashRandom() < 0.5) restartDevice(name);
    }
    if (random() < 0.5) {
      const peer = pick(random, members());
      const before = peer.state;
      const action = () => peer.add(`${pick(random, WORDS)} #${step}`);
      if (crashRandom() < 0.1) {
        crashDuringSave(peer.id, action, "edit");
        recordChange(log, before, cluster.peer(peer.id).state);
      } else {
        action();
        recordChange(log, before, peer.state);
      }
    }
    const waiting = cluster.peers.filter((peer) => peer.membership().joining);
    if (waiting.length > 0 && writeRandom() < 0.3) writeWhileWaiting(pick(writeRandom, waiting).id, step);
    if (crashRandom() < 0.1) {
      const id = pick(crashRandom, ids());
      const others = ids().filter((other) => other !== id);
      const kind = pick(crashRandom, ["restart", "receive"] as const);
      if (kind === "restart" || others.length === 0) {
        restartDevice(id);
      } else {
        // A roster arrives from another device and its save is cut short.
        const from = cluster.peer(pick(crashRandom, others));
        crashDuringSave(id, () => cluster.peer(id).receive(from.id, { kind: "roster", roster: from.roster, reply: false }), "roster");
      }
    }
    check(`seed ${seed}, step ${step}`);
  }

  cluster.network.heal();
  // An admission that a crash lost is made again by whoever made it, as a person would.
  for (const { by, name } of lost) {
    if (!cluster.peer(by).members().includes(name)) {
      cluster.peer(by).admit(name);
      lostAdmissions++;
    }
  }
  const names = ids().sort();
  let settledAfterMs: number | undefined;
  for (let elapsed = 0; elapsed <= 120_000; elapsed += 100) {
    const sameRoster = cluster.peers.every((peer) => peer.members().join() === names.join());
    if (cluster.converged() && sameRoster) {
      settledAfterMs = elapsed;
      break;
    }
    cluster.run(100);
    check(`seed ${seed}, settling at ${elapsed} ms`);
  }
  return { cluster, settledAfterMs, restarts, tornSaves, tornRosterSaves, joiningRestarts, lostAdmissions, joins, waitingWrites };
}

const SEEDS = 40;
const SLOW_TEST_MS = 120_000;

describe("devices that join and crash while saving, over random histories", () => {
  const runs = Array.from({ length: SEEDS }, (_, seed) => simulate(seed));

  it(
    "end with every device on one roster that names all of them, holding the same list, however many saves were cut short",
    () => {
      for (const [seed, run] of runs.entries()) {
        expect(run.settledAfterMs, `seed ${seed}: did not settle`).toBeDefined();
        const names = run.cluster.peers.map((peer) => peer.id).sort();
        for (const peer of run.cluster.peers) {
          expect(peer.members(), `seed ${seed}: ${peer.id}`).toEqual(names);
          expect(peer.membership().joining, `seed ${seed}: ${peer.id}`).toBe(false);
          const held = new Set(peer.items().map((item) => item.id));
          for (const id of run.waitingWrites) expect(held.has(id), `seed ${seed}: ${peer.id} lost ${id}, written while a device was waiting`).toBe(true);
        }
      }
    },
    SLOW_TEST_MS,
  );

  it(
    "end with what every device saved holding its roster, so a restart at the end changes nothing",
    () => {
      for (const [seed, run] of runs.entries()) {
        for (const peer of run.cluster.peers) {
          const restarted = run.cluster.restart(peer.id, 0);
          expect(restarted.members(), `seed ${seed}: ${peer.id}`).toEqual(peer.members());
          expect(restarted.digest(), `seed ${seed}: ${peer.id}`).toBe(peer.digest());
        }
      }
    },
    SLOW_TEST_MS,
  );

  it("are not easy: saves are cut short, many of them saving a roster, devices restart before they are told anything, and an admission is lost", () => {
    const sum = (pick: (run: Run) => number) => runs.reduce((total, run) => total + pick(run), 0);
    expect(sum((run) => run.joins)).toBeGreaterThan(SEEDS * 1.5);
    expect(sum((run) => run.restarts)).toBeGreaterThan(SEEDS * 4);
    expect(sum((run) => run.tornSaves)).toBeGreaterThan(SEEDS);
    expect(sum((run) => run.tornRosterSaves)).toBeGreaterThan(SEEDS * 0.5);
    expect(sum((run) => run.joiningRestarts)).toBeGreaterThan(10);
    expect(sum((run) => run.lostAdmissions)).toBeGreaterThan(0);
    expect(sum((run) => run.waitingWrites.length)).toBeGreaterThan(SEEDS);
  });

  it("repeat: a seed gives the same history twice", () => {
    for (const seed of [0, 1, 2]) {
      const again = simulate(seed);
      const first = runs[seed] as Run;
      expect(again.tornSaves).toBe(first.tornSaves);
      expect(again.restarts).toBe(first.restarts);
      expect(again.cluster.peer("a").digest()).toBe(first.cluster.peer("a").digest());
    }
  });
});
