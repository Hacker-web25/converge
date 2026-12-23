import type { ChecklistState } from "./checklist";
import { bundleLines, restrictTo } from "./bundles";
import { bucketOf } from "./buckets";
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

/**
 * Share out groups of items (see `bucketOf`) into runs, so that the items of each run
 * come to at most `maxItems`, and say which groups are in each run.
 *
 * A group is never cut: a device that is told about a group has to be told about all of
 * it, or it cannot say which items of the group the sender still lacks. A group that has
 * more than `maxItems` items by itself is a run of its own. With groups sized for the
 * length of the list (see `bucketCount`) that only happens when many ids fall into one
 * group by chance, and the run is then a little over the size asked for, not split.
 *
 * `buckets` may be in any order and may repeat; each run lists its groups from the
 * lowest, and runs come in order of their lowest group. Groups with no items go in
 * whichever run is open.
 */
export function bucketRuns(
  state: ChecklistState,
  count: number,
  buckets: Iterable<number>,
  maxItems: number,
): number[][] {
  if (!Number.isInteger(maxItems) || maxItems < 1) {
    throw new RangeError(`a run must hold a whole number of items, at least 1, got ${maxItems}`);
  }
  const wanted = [...new Set(buckets)].sort((a, b) => a - b);
  const sizes = new Map<number, number>();
  for (const id of bundleLines(state).keys()) {
    const bucket = bucketOf(id, count);
    sizes.set(bucket, (sizes.get(bucket) ?? 0) + 1);
  }

  const runs: number[][] = [];
  let run: number[] = [];
  let items = 0;
  for (const bucket of wanted) {
    const size = sizes.get(bucket) ?? 0;
    if (run.length > 0 && items + size > maxItems) {
      runs.push(run);
      run = [];
      items = 0;
    }
    run.push(bucket);
    items += size;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}
