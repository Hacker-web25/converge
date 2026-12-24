/** How a client waits before trying to reconnect. */
export interface BackoffOptions {
  /** The wait before the first retry, before jitter, in milliseconds. Default 500. */
  readonly base?: number;
  /** The most the wait grows to, in milliseconds. Default 30000. */
  readonly max?: number;
  /** Where the jitter comes from: numbers from 0 up to but not including 1. Default `Math.random`. */
  readonly random?: () => number;
}

/**
 * How long to wait before retry number `attempt` (0 for the first), in milliseconds.
 *
 * The wait doubles with each failed attempt, from `base` up to `max`, so a relay that is
 * down for a minute is tried a handful of times and not hammered. Then it is cut to
 * somewhere between half and all of that, at random: if a relay goes down with a thousand
 * devices on it, they all notice together, and without the randomness they would all come
 * back together too, and knock it over again.
 */
export function retryDelay(attempt: number, options: BackoffOptions = {}): number {
  const base = options.base ?? 500;
  const max = options.max ?? 30_000;
  const random = options.random ?? Math.random;
  const ceiling = Math.min(max, base * 2 ** Math.max(0, Math.floor(attempt)));
  // A generator that strays outside 0..1 must not make the wait negative or longer than the ceiling,
  // and one that gives no number at all waits the whole time, which is the careful thing to do.
  const draw = random();
  const spread = Number.isNaN(draw) ? 1 : Math.min(Math.max(draw, 0), 1);
  return Math.round(ceiling / 2 + (ceiling / 2) * spread);
}
