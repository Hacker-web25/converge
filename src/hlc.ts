/**
 * A hybrid logical clock (HLC) timestamp.
 *
 * - `wall`    physical time in milliseconds, as seen by the replica that made the stamp
 * - `counter` breaks ties between events that share the same `wall`
 * - `node`    id of the replica that made the stamp
 *
 * Together the three fields form a total order. That total order is what lets
 * every replica pick the same "last" write without talking to a server.
 */
export interface Hlc {
  readonly wall: number;
  readonly counter: number;
  readonly node: string;
}

/**
 * Total order on stamps: wall time first, then counter, then node id.
 * Returns a negative number if `a` is older, positive if newer, 0 if identical.
 */
export function compareHlc(a: Hlc, b: Hlc): number {
  if (a.wall !== b.wall) return a.wall < b.wall ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  if (a.node !== b.node) return a.node < b.node ? -1 : 1;
  return 0;
}
