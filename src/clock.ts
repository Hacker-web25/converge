import { describeDuration } from "./duration";
import type { Hlc } from "./hlc";

/** Source of physical time in milliseconds. Injectable so tests control time. */
export type WallClock = () => number;

/** Optional settings for a `HybridClock`. */
export interface ClockOptions {
  /**
   * How far ahead of this device's own wall clock, in milliseconds, a stamp from another
   * device may be before the clock will not take it in. A clock set a year ahead stamps
   * its edits a year ahead, and a hybrid clock never goes backwards: every device that took
   * such a stamp in would carry that year with it from then on. 0 refuses anything ahead
   * at all; `Infinity` (the default) takes everything in. Not negative, not NaN.
   */
  readonly maxDrift?: number;
}

/**
 * A stamp from another device was too far ahead of this device's wall clock to be taken in.
 * Nothing about the clock changed.
 */
export class ClockDriftError extends Error {
  constructor(
    /** The stamp that was refused. */
    readonly stamp: Hlc,
    /** How far ahead of the wall clock it was, in milliseconds. */
    readonly aheadBy: number,
    /** The limit it went over, in milliseconds. */
    readonly limit: number,
  ) {
    super(
      `a stamp from ${stamp.node} is ${describeDuration(aheadBy)} ahead of this device's clock, ` +
        `and the limit is ${describeDuration(limit)}`,
    );
    this.name = "ClockDriftError";
  }
}

/**
 * A hybrid logical clock for one replica.
 *
 * It follows the wall clock when the wall clock moves forward and falls back to
 * a counter when it doesn't (same millisecond, or the clock stepped backwards).
 * That keeps every stamp it issues strictly greater than the one before.
 */
export class HybridClock {
  /** How far ahead of this device's wall clock a stamp from another device may be. See `ClockOptions`. */
  readonly maxDrift: number;

  private wall = 0;
  private counter = 0;

  constructor(
    readonly node: string,
    private readonly now: WallClock = Date.now,
    options: ClockOptions = {},
  ) {
    const maxDrift = options.maxDrift ?? Infinity;
    if (typeof maxDrift !== "number" || Number.isNaN(maxDrift) || maxDrift < 0) {
      throw new RangeError(`maxDrift must be 0 or more, got ${String(maxDrift)}`);
    }
    this.maxDrift = maxDrift;
  }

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

  /**
   * Fold a stamp from another replica into this clock. The result is strictly
   * greater than both the local clock and `remote`, so anything written after
   * seeing `remote` is ordered after it, even if this device's wall clock is behind.
   *
   * A stamp more than `maxDrift` ahead of this device's wall clock is not taken in: this
   * throws a `ClockDriftError` and the clock is left exactly as it was. Taking it in would
   * move this device's clock into the other device's future for good, because a hybrid
   * clock never goes back.
   */
  receive(remote: Hlc): Hlc {
    const physical = this.now();
    const ahead = remote.wall - physical;
    if (ahead > this.maxDrift) throw new ClockDriftError(remote, ahead, this.maxDrift);
    return this.fold(remote, physical);
  }

  /**
   * Fold in a stamp that this device made itself, such as the newest one in a checklist it
   * saved last time. It is like `receive` without the limit on drift. The limit is there to
   * keep another device's wrong clock out; a device cannot refuse its own past. If it had
   * written with a clock that ran ahead, it must still be able to open what it wrote, and
   * after this its clock is past all of it, as the clock must be.
   */
  adopt(own: Hlc): Hlc {
    return this.fold(own, this.now());
  }

  private fold(remote: Hlc, physical: number): Hlc {
    const wall = Math.max(this.wall, remote.wall, physical);
    if (wall === this.wall && wall === remote.wall) {
      this.counter = Math.max(this.counter, remote.counter) + 1;
    } else if (wall === this.wall) {
      this.counter += 1;
    } else if (wall === remote.wall) {
      this.counter = remote.counter + 1;
    } else {
      this.counter = 0; // local physical time is ahead of everything we know
    }
    this.wall = wall;
    return this.current();
  }

  /**
   * How far ahead of this device's wall clock a stamp is, in milliseconds. Zero or less when
   * the stamp is not ahead. Only the wall time counts: the counter and the node say nothing
   * about what time it is. This reads the wall clock and changes nothing.
   */
  aheadBy(stamp: Hlc): number {
    return stamp.wall - this.now();
  }

  /** The most recent stamp this clock issued (or the zero stamp if none). */
  current(): Hlc {
    return { wall: this.wall, counter: this.counter, node: this.node };
  }
}
