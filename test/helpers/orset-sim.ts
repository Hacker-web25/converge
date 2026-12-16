import { HybridClock } from "../../src/clock";
import {
  addToSet,
  emptyOrSet,
  mergeOrSets,
  removeFromSet,
  type OrSetState,
} from "../../src/orset";
import { mulberry32, pick, randomInt } from "./prng";

export const ITEMS = ["milk", "eggs", "bread", "rice"];

/** One device holding one OR-Set, syncing by state exchange. */
export class SetReplica {
  state: OrSetState = emptyOrSet();

  constructor(readonly clock: HybridClock) {}

  add(element: string): void {
    this.state = addToSet(this.state, this.clock, element);
  }

  remove(element: string): void {
    this.state = removeFromSet(this.state, element);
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
  let physicalNow = 1_000_000;
  const skews = ["a", "b", "c"].map(() => randomInt(random, 10_001) - 5_000);
  const replicas = ["a", "b", "c"].map(
    (node, i) => new SetReplica(new HybridClock(node, () => physicalNow + (skews[i] ?? 0))),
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
  return { replicas };
}

/** Let every replica pull from every other, twice, so nothing is left unsynced. */
export function settle(replicas: SetReplica[]): void {
  for (let round = 0; round < 2; round++) {
    for (const from of replicas) {
      for (const to of replicas) to.syncFrom(from);
    }
  }
}
