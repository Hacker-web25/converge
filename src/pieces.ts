import type { ChecklistState } from "./checklist";
import { bundleLines, restrictTo } from "./bundles";
import { byCode } from "./order";

/**
 * Cut a checklist into pieces of at most `maxItems` items each, as checklists that
 * each stand on their own (see `restrictTo`).
 *
 * The pieces share no item, and merging all of them gives back the checklist they
 * were cut from. Merging is the same whichever order they arrive in, and merging one
 * twice changes nothing, so pieces can be sent as separate messages that are lost,
 * repeated or overtaken on the way: whatever arrives is simply merged, and what does
 * not arrive is still missing, which the next greeting finds out.
 *
 * Items go into pieces in order of id, so the same checklist is always cut the same
 * way. A checklist with no items makes no pieces.
 */
export function splitState(state: ChecklistState, maxItems: number): ChecklistState[] {
  if (!Number.isInteger(maxItems) || maxItems < 1) {
    throw new RangeError(`a piece must hold a whole number of items, at least 1, got ${maxItems}`);
  }
  const ids = [...bundleLines(state).keys()].sort(byCode);
  const pieces: ChecklistState[] = [];
  for (let at = 0; at < ids.length; at += maxItems) {
    pieces.push(restrictTo(state, new Set(ids.slice(at, at + maxItems))));
  }
  return pieces;
}
