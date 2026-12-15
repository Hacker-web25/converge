import type { Hlc } from "./hlc";

/** Source of physical time in milliseconds. Injectable so tests control time. */
export type WallClock = () => number;

/**
 * A hybrid logical clock for one replica.
 *
 * It follows the wall clock when the wall clock moves forward and falls back to
 * a counter when it doesn't (same millisecond, or the clock stepped backwards).
 * That keeps every stamp it issues strictly greater than the one before.
 */
export class HybridClock {
  private wall = 0;
  private counter = 0;

  constructor(
    readonly node: string,
    private readonly now: WallClock = Date.now,
  ) {}

  /** Stamp a local event. Strictly greater than every stamp this clock issued before. */
  tick(): Hlc {
    const physical = this.now();
    if (physical > this.wall) {
      this.wall = physical;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return this.current();
  }

  /** The most recent stamp this clock issued (or the zero stamp if none). */
  current(): Hlc {
    return { wall: this.wall, counter: this.counter, node: this.node };
  }
}
