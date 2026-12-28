import { stampsOf, type ChecklistState } from "./checklist";
import { compareHlc, type Hlc } from "./hlc";

/**
 * The newest stamp a device holds from each device that has written something it holds, itself
 * included, keyed by that device's name.
 *
 * It is a high-water mark, not a version vector. A device can hold a new item from another
 * device without holding an older one, because a long list travels in groups of items and a
 * group can arrive before another. So a stamp in a frontier says "a stamp at least this new from
 * this device has been held", and nothing about what came before it.
 *
 * A frontier only ever grows. It is kept separately from the checklist because it has to
 * outlive it: a device must remember the newest stamp it has held even when the data that
 * carried the stamp has been thrown away, or its clock could be set back behind its own past.
 *
 * Frontiers are never changed once made, like checklist states.
 */
export type Frontier = ReadonlyMap<string, Hlc>;

/** A frontier that holds nothing. */
export function emptyFrontier(): Frontier {
  return new Map();
}

/**
 * The frontier of everything a checklist holds: for each device, the newest stamp from it that
 * appears in a register, an add or a removal marker. A checklist state is never changed once
 * made, so the answer is kept for as long as the state object is in use.
 */
export function frontierOf(state: ChecklistState): Frontier {
  const known = frontiers.get(state);
  if (known !== undefined) return known;
  const found = new Map<string, Hlc>();
  for (const stamp of stampsOf(state)) {
    const held = found.get(stamp.node);
    if (held === undefined || compareHlc(stamp, held) > 0) found.set(stamp.node, stamp);
  }
  frontiers.set(state, found);
  return found;
}

const frontiers = new WeakMap<ChecklistState, Frontier>();

/**
 * Take one stamp in. The result holds it when it is newer than what the frontier held from
 * that device, and is the frontier itself, untouched, when it is not.
 */
export function observe(frontier: Frontier, stamp: Hlc): Frontier {
  const held = frontier.get(stamp.node);
  if (held !== undefined && compareHlc(stamp, held) <= 0) return frontier;
  const next = new Map(frontier);
  next.set(stamp.node, stamp);
  return next;
}

/**
 * Join two frontiers: for each device, the newer of the two stamps. It is the frontier of a
 * device that held everything both held. Like the merges it goes with, it gives the same
 * answer in any order and however often it is repeated. It returns `a` itself when `b` adds
 * nothing to it.
 */
export function mergeFrontiers(a: Frontier, b: Frontier): Frontier {
  let merged: Map<string, Hlc> | undefined;
  for (const [node, stamp] of b) {
    const held = (merged ?? a).get(node);
    if (held !== undefined && compareHlc(stamp, held) <= 0) continue;
    merged ??= new Map(a);
    merged.set(node, stamp);
  }
  return merged ?? a;
}
