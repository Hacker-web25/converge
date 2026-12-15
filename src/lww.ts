import type { HybridClock } from "./clock";
import type { Hlc } from "./hlc";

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
