import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { compareHlc } from "../src/hlc";
import { mergeRegister, writeRegister, type LwwRegister } from "../src/lww";
import { mulberry32, pick, randomInt } from "./helpers/prng";

type Reg = LwwRegister<string>;

/** One device holding one register, syncing by state exchange (state-based gossip). */
class Replica {
  state: Reg | undefined;

  constructor(readonly clock: HybridClock) {}

  write(value: string): Reg {
    this.state = writeRegister(this.clock, value);
    return this.state;
  }

  /** Pull another replica's state into this one. */
  syncFrom(other: Replica): void {
    if (!other.state) return;
    this.clock.receive(other.state.stamp);
    this.state = this.state ? mergeRegister(this.state, other.state) : other.state;
  }
}

/** Run one random history and return the replicas plus every write that happened. */
function simulate(seed: number) {
  const random = mulberry32(seed);
  let physicalNow = 1_000_000;
  // Each device's wall clock is off by up to +/- 5 seconds from true time.
  const skews = ["a", "b", "c"].map(() => randomInt(random, 10_001) - 5_000);
  const replicas = ["a", "b", "c"].map(
    (node, i) => new Replica(new HybridClock(node, () => physicalNow + (skews[i] ?? 0))),
  );

  const writes: Reg[] = [];
  for (let step = 0; step < 60; step++) {
    physicalNow += randomInt(random, 21); // 0-20 ms pass between steps
    const replica = pick(random, replicas);
    if (random() < 0.5) {
      writes.push(replica.write(`${replica.clock.node}-${step}`));
    } else {
      replica.syncFrom(pick(random, replicas));
    }
  }
  return { replicas, writes };
}

describe("convergence under random histories", () => {
  const SEEDS = 200;

  it(`all replicas end up identical after syncing, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas } = simulate(seed);

      // Settle: every replica pulls from every other, twice.
      for (let round = 0; round < 2; round++) {
        for (const from of replicas) {
          for (const to of replicas) to.syncFrom(from);
        }
      }

      const [first, ...rest] = replicas;
      for (const other of rest) {
        expect(other.state, `seed ${seed}: replicas diverged`).toEqual(first?.state);
      }
    }
  });

  it(`the surviving value is the write with the highest stamp, for ${SEEDS} seeds`, () => {
    for (let seed = 0; seed < SEEDS; seed++) {
      const { replicas, writes } = simulate(seed);
      for (const from of replicas) {
        for (const to of replicas) to.syncFrom(from);
      }

      const newest = writes.reduce((best, w) => (compareHlc(w.stamp, best.stamp) > 0 ? w : best));
      for (const replica of replicas) {
        expect(replica.state, `seed ${seed}: wrong winner`).toEqual(newest);
      }
    }
  });
});
