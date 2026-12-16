import { HybridClock } from "../../src/clock";
import {
  addToSet,
  emptyOrSet,
  mergeOrSets,
  removeFromSet,
  type OrSetState,
  type Tag,
} from "../../src/orset";
import { mulberry32, pick, randomInt } from "./prng";

export const ITEMS = ["milk", "eggs", "bread", "rice"];

/**
 * A record of what the simulation did, kept apart from the OR-Set state so a
 * test can work out the right answer without using the code under test.
 */
export interface OpLog {
  /** Every add that happened anywhere: tag -> element. */
  readonly adds: Map<Tag, string>;
  /** Every tag that some removal covered at the moment it was made. */
  readonly covered: Set<Tag>;
}

/** One device holding one OR-Set, syncing by state exchange. */
export class SetReplica {
  state: OrSetState = emptyOrSet();

  constructor(
    readonly clock: HybridClock,
    private readonly log?: OpLog,
  ) {}

  add(element: string): void {
    const before = this.state;
    this.state = addToSet(before, this.clock, element);
    for (const [tag, added] of this.state.adds) {
      if (!before.adds.has(tag)) this.log?.adds.set(tag, added);
    }
  }

  remove(element: string): void {
    const before = this.state;
    this.state = removeFromSet(before, element);
    for (const tag of this.state.removed) {
      if (!before.removed.has(tag)) this.log?.covered.add(tag);
    }
  }

  /** Pull another replica's state into this one. */
  syncFrom(other: SetReplica): void {
    this.state = mergeOrSets(this.state, other.state);
  }
}

/**
 * Run one random history on three replicas: adds, removes and partial syncs,
 * with each device's wall clock skewed by up to +/- 5 seconds.
 */
export function simulateOrSet(seed: number, steps = 80) {
  const random = mulberry32(seed);
  const log: OpLog = { adds: new Map(), covered: new Set() };
  let physicalNow = 1_000_000;
  const skews = ["a", "b", "c"].map(() => randomInt(random, 10_001) - 5_000);
  const replicas = ["a", "b", "c"].map(
    (node, i) =>
      new SetReplica(new HybridClock(node, () => physicalNow + (skews[i] ?? 0)), log),
  );

  for (let step = 0; step < steps; step++) {
    physicalNow += randomInt(random, 21);
    const replica = pick(random, replicas);
    const roll = random();
    if (roll < 0.4) {
      replica.add(pick(random, ITEMS));
    } else if (roll < 0.65) {
      replica.remove(pick(random, ITEMS));
    } else {
      replica.syncFrom(pick(random, replicas));
    }
  }
  return { replicas, log };
}

/** Let every replica pull from every other, twice, so nothing is left unsynced. */
export function settle(replicas: SetReplica[]): void {
  for (let round = 0; round < 2; round++) {
    for (const from of replicas) {
      for (const to of replicas) to.syncFrom(from);
    }
  }
}
