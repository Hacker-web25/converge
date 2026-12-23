import { hash53 } from "./digest";

/** The fewest groups items are sorted into. */
export const MIN_BUCKETS = 8;

/**
 * The most groups items are sorted into. A checklist cannot hold enough items for
 * this to matter (what a browser keeps for one page is a few million characters),
 * and it keeps what a device reads off the wire, 14 characters a group, bounded.
 */
export const MAX_BUCKETS = 4096;

/**
 * How many groups to sort `items` items into.
 *
 * Telling two devices apart costs one fingerprint per group, and then sending the
 * groups that differ costs the items in those groups. With `g` groups and `n`
 * items the first is about `g` and the second about `n / g` for each group that
 * differs, which is smallest near the square root of `n`. The count is a power of
 * two, rounded up, so it only changes when the list has doubled, not at every edit.
 */
export function bucketCount(items: number): number {
  if (!Number.isSafeInteger(items) || items < 0) {
    throw new RangeError(`items must be a whole number, 0 or more, got ${items}`);
  }
  let count = MIN_BUCKETS;
  while (count < MAX_BUCKETS && count * count < items) count *= 2;
  return count;
}

/**
 * Which of `count` groups an item belongs to, from its id alone.
 *
 * Every device gives the same answer for the same id and count, whatever else it
 * holds and whatever the item contains, so an item stays in its group as it is
 * edited, and two devices that sort into the same number of groups agree on who
 * is in which.
 */
export function bucketOf(id: string, count: number): number {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new RangeError(`count must be a whole number, 1 or more, got ${count}`);
  }
  return hash53(id) % count;
}
