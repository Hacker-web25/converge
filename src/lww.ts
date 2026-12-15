import type { HybridClock } from "./clock";
import { compareHlc, type Hlc } from "./hlc";

/**
 * A last-writer-wins register: one value plus the stamp of the write that
 * produced it. A single field of a checklist item (its text, or its done flag)
 * is one of these.
 */
export interface LwwRegister<T> {
  readonly value: T;
  readonly stamp: Hlc;
}

/** Write a new value, stamped by this replica's clock. */
export function writeRegister<T>(clock: HybridClock, value: T): LwwRegister<T> {
  return { value, stamp: clock.tick() };
}

/**
 * Merge two copies of the same register: the higher stamp wins.
 *
 * Stamps are totally ordered by (wall, counter, node), so two different writes
 * never tie. Every replica therefore picks the same winner, whichever copy it
 * thinks of as "local". Identical stamps mean the same write, so either copy will do.
 */
export function mergeRegister<T>(a: LwwRegister<T>, b: LwwRegister<T>): LwwRegister<T> {
  return compareHlc(a.stamp, b.stamp) >= 0 ? a : b;
}
