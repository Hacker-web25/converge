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
